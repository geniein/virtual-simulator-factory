use super::*;
fn convert(data: &mut [u8; 96]) {
    for v in data[16..48].chunks_exact_mut(4) {
        v.rotate_left(2)
    }
    for v in data.chunks_exact_mut(2) {
        v.swap(0, 1)
    }
}
pub fn handle(m: &mut Image, b: &[u8], base: usize) -> Bytes {
    let reply = |code: u16, data: &[u8]| {
        let mut h = b[..9].to_vec();
        h[0] = 208;
        h[7..9].copy_from_slice(&((2 + data.len()) as u16).to_le_bytes());
        h.extend(code.to_le_bytes());
        h.extend(data);
        h
    };
    let err = |code| reply(code, &[]);
    if b.len() < 21 {
        return err(0xc061);
    }
    let write = match le(b, 11) {
        0x401 => false,
        0x1401 => true,
        _ => return err(0xc059),
    };
    let bit = match le(b, 13) {
        0 => false,
        1 => true,
        _ => return err(0xc059),
    };
    let area = match b[18] {
        168 if !bit => b'D',
        144 => b'M',
        156 => b'I',
        157 => b'Q',
        _ => return err(0xc05b),
    };
    let mut start = little(&b[15..18]) as usize;
    let n = le(b, 19) as usize;
    let size = if bit { n.div_ceil(2) } else { 2 * n };
    if b.len() != 21 + if write { size } else { 0 } {
        return err(0xc061);
    }
    if n == 0 {
        return err(0xc051);
    }
    if area == b'D' {
        if start < base || start + n > base + 48 {
            return err(0xc051);
        }
        start = (start - base) * 2;
        let mut data = m.data;
        convert(&mut data);
        if !write {
            return reply(0, &data[start..start + size]);
        }
        data[start..start + size].copy_from_slice(&b[21..]);
        convert(&mut data);
        return err(if m.write(start, &data[start..start + size]).is_ok() {
            0
        } else {
            0xc052
        });
    }
    let count = if bit { n } else { n * 16 };
    if start + count > if area == b'M' { 48 } else { 64 } {
        return err(0xc051);
    }
    if write && area != b'M' {
        return err(0xc05b);
    }
    let source = m.bits(area) >> start;
    let mut data = vec![0; size];
    let mut value = 0;
    for i in 0..count {
        let (j, shift) = if bit {
            (i / 2, 4 - 4 * (i % 2))
        } else {
            (i / 8, i % 8)
        };
        if write {
            let v = (b[21 + j] >> shift) & if bit { 15 } else { 1 };
            if v > 1 {
                return err(0xc054);
            }
            value |= u64::from(v) << i;
        } else {
            data[j] |= (((source >> i) & 1) as u8) << shift
        }
    }
    if write {
        return err(if m.set(start, count, value).is_ok() {
            0
        } else {
            0xc052
        });
    }
    reply(0, &data)
}
