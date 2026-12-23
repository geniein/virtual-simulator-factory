use super::*;
fn reply(b: &[u8], p: &[u8], data: &[u8], error: u16) -> Bytes {
    let mut out = vec![3, 0, 0, 0, 2, 240, 128, 50, 3, 0, 0, b[11], b[12]];
    out.extend((p.len() as u16).to_be_bytes());
    out.extend((data.len() as u16).to_be_bytes());
    out.extend(error.to_be_bytes());
    out.extend(p);
    out.extend(data);
    let n = out.len() as u16;
    out[2..4].copy_from_slice(&n.to_be_bytes());
    out
}
fn item(m: &mut Image, s: &[u8], body: Option<&[u8]>, db: u16) -> Result<Bytes> {
    let n = be(s, 4) as usize;
    if n == 0 || s[..3] != [18, 10, 16] {
        return Err(6);
    }
    let size = n * match s[3] {
        1..=3 => 1,
        4 | 5 => 2,
        6..=8 => 4,
        _ => return Err(6),
    };
    let bit = s[3] == 1;
    let area = match s[8] {
        129 => b'I',
        130 => b'Q',
        131 => b'M',
        132 => b'D',
        _ => return Err(6),
    };
    if area == b'D' && be(s, 6) != db {
        return Err(10);
    }
    let addr = ((s[9] as usize) << 16) + be(s, 10) as usize;
    let pos = addr / 8;
    if (bit && n != 1)
        || (!bit && addr % 8 != 0)
        || pos + size
            > match area {
                b'D' => 96,
                b'M' => 6,
                _ => 8,
            }
    {
        return Err(5);
    }
    if let Some(bytes) = body {
        if bytes.len() != size {
            return Err(7);
        }
        let result = match area {
            b'D' if !bit => m.write(pos, bytes),
            b'M' => m.set(addr, if bit { 1 } else { 8 * size }, little(bytes)),
            _ => return Err(3),
        };
        result.map_err(|e| if e == 6 { 3 } else { 5 })?;
        return Ok(vec![255]);
    }
    let mem = m.bits(area).to_le_bytes();
    let data = if area == b'D' { &m.data[..] } else { &mem[..] };
    if bit {
        return Ok(vec![255, 3, 0, 1, (data[pos] >> (addr % 8)) & 1]);
    }
    let mut out = vec![255, 4];
    out.extend(((size * 8) as u16).to_be_bytes());
    out.extend(&data[pos..pos + size]);
    Ok(out)
}
pub fn handle(m: &mut Image, b: &[u8], db: u16, s: &mut Session) -> Option<Bytes> {
    if b[5] == 224 && b.len() >= 11 && b[4] as usize == b.len() - 5 {
        let mut ack = b.to_vec();
        ack[5] = 208;
        ack[6..8].copy_from_slice(&b[8..10]);
        ack[8..10].copy_from_slice(&1u16.to_be_bytes());
        s.iso = true;
        s.pdu = 0;
        return Some(ack);
    }
    if !s.iso || b.len() < 19 || b[4..9] != [2, 240, 128, 50, 1] {
        return None;
    }
    let fail = || Some(reply(b, &[], &[], 0x8104));
    let plen = be(b, 13) as usize;
    let dl = be(b, 15) as usize;
    if 17 + plen + dl != b.len() {
        return fail();
    }
    if b[17] == 240 && plen == 8 {
        s.pdu = usize::from(be(b, 23)).min(960);
        let mut p = vec![240, 0, 0, 1, 0, 1];
        p.extend((s.pdu as u16).to_be_bytes());
        return Some(reply(b, &p, &[], 0));
    }
    let n = b[18] as usize;
    if s.pdu < 32
        || b.len() > s.pdu + 7
        || !(1..=20).contains(&n)
        || !matches!(b[17], 4 | 5)
        || plen != 2 + 12 * n
    {
        return fail();
    }
    let write = b[17] == 5;
    let mut bodies = vec![None; n];
    let mut pos = 17 + plen;
    if write {
        for (i, body) in bodies.iter_mut().enumerate() {
            if pos + 4 > b.len() {
                return fail();
            }
            let size = usize::from(be(b, pos + 2));
            let bytes = match b[pos + 1] {
                3..=5 => size.div_ceil(8),
                6 | 7 | 9 => size,
                _ => return fail(),
            };
            pos += 4;
            if pos + bytes > b.len() {
                return fail();
            }
            *body = Some(&b[pos..pos + bytes]);
            pos += bytes;
            if i + 1 < n {
                pos += bytes % 2
            }
        }
    }
    if pos != b.len() && !(write && pos + 1 == b.len() && b[pos] == 0) {
        return fail();
    }
    let mut data = vec![];
    for (i, body) in bodies.into_iter().enumerate() {
        let result = item(m, &b[19 + 12 * i..31 + 12 * i], body, db).unwrap_or_else(|e| {
            if write {
                vec![e]
            } else {
                vec![e, 0, 0, 0]
            }
        });
        data.extend(result);
        if !write && i + 1 < n && data.len() % 2 == 1 {
            data.push(0)
        }
    }
    if data.len() + 14 > s.pdu {
        return fail();
    }
    Some(reply(b, &b[17..19], &data, 0))
}
