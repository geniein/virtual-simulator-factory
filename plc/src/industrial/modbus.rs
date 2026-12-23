use super::*;
fn pdu(m: &mut Image, b: &[u8], base: usize) -> Result<Bytes> {
    if b[6] != 1 {
        return Err(11);
    }
    let fc = b[7];
    if !matches!(fc, 1..=6 | 15 | 16) {
        return Err(1);
    }
    let multi = fc >= 15;
    if b.len() < 12 || (!multi && b.len() != 12) {
        return Err(3);
    }
    let pos = (be(b, 8) as usize).checked_sub(base).ok_or(2)?;
    let val = be(b, 10) as usize;
    let count = if matches!(fc, 5 | 6) { 1 } else { val };
    let bit = matches!(fc, 1 | 2 | 5 | 15);
    let size = if bit { count.div_ceil(8) } else { count * 2 };
    if count == 0 || multi && (b.len() != 13 + size || b[12] as usize != size) {
        return Err(3);
    }
    if pos + count > 64 {
        return Err(2);
    }
    if fc <= 4 {
        let mut out = vec![fc, size as u8];
        match fc {
            1 | 2 => {
                if fc == 1 && pos < 16 {
                    return Err(2);
                }
                let value = (if fc == 1 { m.inputs } else { m.sensed } >> pos) & mask(count);
                out.extend(&value.to_le_bytes()[..size]);
            }
            3 if pos >= 16 => out.extend(&m.data[(pos - 16) * 2..(pos + count - 16) * 2]),
            3 if pos + count <= 3 => {
                for i in pos..pos + count {
                    out.extend(((m.inputs >> (16 + 16 * i)) as u16).to_be_bytes())
                }
            }
            4 if pos + count <= 8 => {
                for i in pos..pos + count {
                    let v = if i < 4 { m.sensed } else { m.outputs };
                    out.extend(((v >> (16 * (i % 4))) as u16).to_be_bytes())
                }
            }
            _ => return Err(2),
        }
        return Ok(out);
    }
    let data = if multi { &b[13..] } else { &b[10..12] };
    if bit {
        if pos < 16 {
            return Err(2);
        }
        let v = if fc == 5 {
            match val {
                0 => 0,
                65280 => 1,
                _ => return Err(3),
            }
        } else {
            little(data) & mask(count)
        };
        m.set(pos - 16, count, v)?;
    } else if pos >= 16 {
        m.write((pos - 16) * 2, data)?
    } else if pos + count <= 3 {
        let v = data
            .chunks_exact(2)
            .rev()
            .fold(0u64, |v, p| (v << 16) | u64::from(be(p, 0)));
        m.set(pos * 16, count * 16, v)?;
    } else {
        return Err(2);
    }
    Ok(b[7..12].to_vec())
}
pub fn handle(m: &mut Image, b: &[u8], base: usize) -> Bytes {
    let mut h = b[..7].to_vec();
    let p = pdu(m, b, base).unwrap_or_else(|e| vec![b[7] | 128, e]);
    h[4..6].copy_from_slice(&((1 + p.len()) as u16).to_be_bytes());
    h.extend(p);
    h
}
