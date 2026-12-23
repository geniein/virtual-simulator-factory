use super::*;
use std::sync::atomic::AtomicU32;
static NEXT: AtomicU32 = AtomicU32::new(1);
fn id() -> u32 {
    NEXT.fetch_add(1, Ordering::Relaxed).max(1)
}
fn d(b: &[u8], i: usize) -> u32 {
    u32::from_le_bytes(b[i..i + 4].try_into().unwrap())
}
fn tags() -> impl Iterator<Item = (String, u8, usize, usize)> {
    [
        ("Word", 3, 8, 0xc3, 0, 2),
        ("DWord", 0, 4, 0xc4, 16, 4),
        ("Float", 0, 4, 0xca, 32, 4),
        ("String", 0, 2, 0xd0, 48, 24),
        ("I", 0, 64, 193, 0, 0),
        ("Q", 0, 64, 193, 0, 0),
        ("M", 0, 48, 193, 0, 0),
    ]
    .into_iter()
    .flat_map(|(name, start, count, t, base, len)| {
        (0..count).map(move |i| (format!("{}{}", name, i + start), t, base + i * len, i))
    })
}
fn tag(m: &mut Image, name: &[u8], body: &[u8], write: bool, prefix: &str) -> Result<Bytes> {
    let name = std::str::from_utf8(name)
        .map_err(|_| 5u8)?
        .to_ascii_lowercase();
    let key = name.strip_prefix(prefix).ok_or(5u8)?;
    let (label, t, pos, i) = tags().find(|v| v.0.eq_ignore_ascii_case(key)).ok_or(5u8)?;
    let size = match t {
        193 => 1,
        195 => 2,
        208 => 24,
        _ => 4,
    };
    if body.len() < if write { 4 } else { 2 } || le(body, if write { 2 } else { 0 }) != 1 {
        return Err(19);
    }
    if write {
        if le(body, 0) != u16::from(t) {
            return Err(3);
        }
        let b = &body[4..];
        if t == 193 {
            if !label.starts_with('M') || b.len() != 1 {
                return Err(15);
            }
            m.set(i, 1, u64::from(b[0] != 0)).map_err(|_| 12u8)?;
        } else {
            let mut bytes = vec![0; size];
            if t == 208 {
                if b.len() < 2
                    || b.len() > 26
                    || le(b, 0) as usize + 2 != b.len()
                    || b[2..].contains(&0)
                {
                    return Err(19);
                }
                bytes[..b.len() - 2].copy_from_slice(&b[2..]);
            } else {
                if b.len() != size {
                    return Err(19);
                }
                bytes.copy_from_slice(b);
                bytes.reverse();
            }
            m.write(pos, &bytes).map_err(|_| 12u8)?;
        }
        return Ok(vec![]);
    }
    let mut data = vec![t, 0];
    if t == 193 {
        data.push(if m.bits(label.as_bytes()[0]) & (1 << i) != 0 {
            255
        } else {
            0
        })
    } else if t == 208 {
        let raw = &m.data[pos..pos + size];
        let n = raw.iter().position(|v| *v == 0).unwrap_or(size);
        data.extend((n as u16).to_le_bytes());
        data.extend(&raw[..n]);
    } else {
        data.extend(m.data[pos..pos + size].iter().rev())
    }
    Ok(data)
}
fn service(m: &mut Image, b: &[u8], prefix: &str, s: &mut Session, depth: usize) -> Bytes {
    let code = b.first().copied().unwrap_or(0);
    let reply = |status: u8, data: &[u8]| {
        let mut v = vec![code | 128, 0, status, 0];
        v.extend(data);
        v
    };
    let err = |e| reply(e, &[]);
    if b.len() < 4 || depth > 2 {
        return err(19);
    }
    let end = 2 + 2 * b[1] as usize;
    if end < 4 || end > b.len() {
        return err(19);
    }
    let path = &b[2..end];
    let body = &b[end..];
    if path[0] == 145 && matches!(code, 76 | 77) {
        let n = path[1] as usize;
        if n + 2 > path.len() {
            return err(4);
        }
        return match tag(m, &path[2..2 + n], body, code == 77, prefix) {
            Ok(v) => reply(0, &v),
            Err(e) => err(e),
        };
    }
    if path[0] != 32 {
        return err(5);
    }
    match (path[1], code) {
        (6, 82) if body.len() >= 4 => {
            let n = le(body, 2) as usize;
            if n + 4 > body.len() {
                return err(19);
            }
            service(m, &body[4..4 + n], prefix, s, depth + 1)
        }
        (6, 84 | 91) if body.len() >= 36 => {
            s.ot = id();
            s.to = d(body, 6);
            if s.to == 0 {
                s.to = id()
            }
            let mut data = s.ot.to_le_bytes().to_vec();
            data.extend(s.to.to_le_bytes());
            data.extend(&body[10..18]);
            data.extend(100000u32.to_le_bytes().repeat(2));
            data.extend([0, 0]);
            reply(0, &data)
        }
        (6, 78) if body.len() >= 10 => {
            s.ot = 0;
            s.to = 0;
            let mut data = body[2..10].to_vec();
            data.extend([0, 0]);
            reply(0, &data)
        }
        (1, 1) => reply(
            0,
            b"\x01\0\x0e\0\x01\0\x20\0\x60\x30\x01\0\0\0\x07VSF PLC\x03",
        ),
        (107, 85) => {
            let first = match path.get(2) {
                Some(37) if path.len() >= 6 => le(path, 4) as usize,
                Some(38) if path.len() >= 8 => d(path, 4) as usize,
                _ => path.get(3).copied().unwrap_or(0) as usize,
            };
            let mut data = vec![];
            for (i, (name, t, _, _)) in tags().enumerate().skip(first.saturating_sub(1)) {
                let name = format!("{prefix}{name}");
                if data.len() + 8 + name.len() > 440 {
                    return reply(6, &data);
                }
                data.extend(((i + 1) as u32).to_le_bytes());
                data.extend((name.len() as u16).to_le_bytes());
                data.extend(name.bytes());
                data.extend([t, 0]);
            }
            reply(0, &data)
        }
        (2, 10) if body.len() >= 2 && depth < 2 => {
            let n = le(body, 0) as usize;
            if !(1..=64).contains(&n) || body.len() < 2 + 2 * n {
                return err(19);
            }
            let mut off: Vec<_> = (0..n).map(|i| le(body, 2 + i * 2) as usize).collect();
            off.push(body.len());
            if off[0] != 2 + 2 * n || off.windows(2).any(|w| w[0] >= w[1]) {
                return err(4);
            }
            let mut data = vec![0; 2 + 2 * n];
            data[0] = n as u8;
            let mut status = 0;
            for (i, w) in off.windows(2).enumerate() {
                let r = service(m, &body[w[0]..w[1]], prefix, s, depth + 1);
                if data.len() + r.len() > 8100 {
                    return err(26);
                }
                if r[2] != 0 {
                    status = 30
                }
                let p = data.len() as u16;
                data[2 + i * 2..4 + i * 2].copy_from_slice(&p.to_le_bytes());
                data.extend(r);
            }
            reply(status, &data)
        }
        _ => err(8),
    }
}
pub fn handle(m: &mut Image, b: &[u8], prefix: &str, s: &mut Session) -> Option<Bytes> {
    let cmd = le(b, 0);
    let reply = |status: u32, data: &[u8], session: u32| {
        let mut v = b[..24].to_vec();
        v[2..4].copy_from_slice(&(data.len() as u16).to_le_bytes());
        v[4..8].copy_from_slice(&session.to_le_bytes());
        v[8..12].copy_from_slice(&status.to_le_bytes());
        v.extend(data);
        Some(v)
    };
    let err = |status| reply(status, &[], d(b, 4));
    if cmd == 101 {
        if b.len() != 28 || d(b, 24) != 1 {
            return err(105);
        }
        *s = Session {
            session: id(),
            ..Default::default()
        };
        return reply(0, &b[24..], s.session);
    }
    if s.session == 0 || s.session != d(b, 4) {
        return err(100);
    }
    if cmd == 102 {
        *s = Session::default();
        return Some(vec![]);
    }
    if !matches!(cmd, 111 | 112) {
        return err(1);
    }
    let connected = cmd == 112;
    let at = if connected { 40 } else { 36 };
    if b.len() < at + 6
        || le(b, 30) != 2
        || le(b, 32) != if connected { 161 } else { 0 }
        || le(b, 34) != if connected { 4 } else { 0 }
        || le(b, at) != if connected { 177 } else { 178 }
        || le(b, at + 2) as usize != b.len() - at - 4
    {
        return err(3);
    }
    if connected && (s.ot == 0 || s.ot != d(b, 36)) {
        return err(100);
    }
    let mut data = b[24..at + 4].to_vec();
    data[..6].fill(0);
    if connected {
        data[12..16].copy_from_slice(&s.to.to_le_bytes());
        data.extend(&b[44..46])
    }
    data.extend(service(
        m,
        &b[if connected { 46 } else { 40 }..],
        prefix,
        s,
        0,
    ));
    let size = (data.len() - (at - 24) - 4) as u16;
    data[at - 22..at - 20].copy_from_slice(&size.to_le_bytes());
    reply(0, &data, s.session)
}
