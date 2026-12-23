//! A bounded boolean PLC. I, Q and M are separate 64-bit images.
mod blocks;
pub mod industrial;
pub mod network;
use blocks::{Block, Kind};

#[derive(Debug, Clone, Copy)]
enum Op {
    Load(usize), Store(usize), And, Or, Not, Const(bool),
    Call(Kind, usize, u32), Output(usize),
}

pub struct Cpu {
    code: Vec<Op>,
    bits: [bool; 448], // I/Q/M followed by private BOOL slots
    blocks: [Block; 64],
    pub data: [u8; 96],
    pub scans: u64,
}

impl Cpu {
    pub fn load(program: &str) -> Result<Self, String> {
        let mut code = Vec::new();
        let mut called = [false; 64];
        let mut depth: usize = 0;
        for token in program.split_whitespace() {
            if code.len() >= 4096 { return Err("program exceeds 4096 instructions".into()); }
            let op = match token {
                "AND" | "OR" if depth >= 2 => {
                    depth -= 1;
                    if token == "AND" { Op::And } else { Op::Or }
                }
                "NOT" if depth >= 1 => Op::Not,
                "TRUE" | "FALSE" => { depth += 1; Op::Const(token == "TRUE") },
                _ if token.contains(':') => {
                    let mut parts = token.split(':');
                    let kind = Kind::parse(parts.next().unwrap()).ok_or("unknown block")?;
                    let id: usize = parts.next().ok_or("missing instance")?.parse().map_err(|_| "bad instance")?;
                    let preset: u32 = parts.next().ok_or("missing preset")?.parse().map_err(|_| "bad preset")?;
                    if parts.next().is_some() || id >= 64 || called[id] || depth != kind.arity() {
                        return Err(format!("invalid block call {token}"));
                    }
                    called[id] = true;
                    depth = 0;
                    Op::Call(kind, id, preset)
                }
                _ if token.starts_with('B') => {
                    let id: usize = token[1..].parse().map_err(|_| "bad block reference")?;
                    if id >= 64 || !called[id] { return Err(format!("unknown block {token}")); }
                    depth += 1;
                    Op::Output(id)
                }
                _ => {
                    let tag = token.trim_start_matches('=');
                    let base = match tag.as_bytes().first().copied() {
                        Some(b'I') => 0, Some(b'Q') => 64, Some(b'M') => 128, Some(b'L') => 192,
                        _ => return Err(format!("invalid instruction {token}")),
                    };
                    let bit = tag[1..].parse::<usize>().ok().filter(|i| *i < (if base == 192 { 256 } else { 64 }))
                        .ok_or_else(|| format!("invalid address {tag}"))?;
                    if token.starts_with('=') {
                        if depth != 1 || base == 0 { return Err(format!("invalid store {token}")); }
                        depth = 0;
                        Op::Store(base + bit)
                    } else { depth += 1; Op::Load(base + bit) }
                }
            };
            if depth > 64 { return Err("expression too deep".into()); }
            code.push(op);
        }
        if depth != 0 || code.is_empty() { return Err("incomplete program".into()); }
        Ok(Self { code, data: [0; 96], bits: [false; 448], blocks: [Block::default(); 64], scans: 0 })
    }

    pub fn reset(&mut self) { self.data.fill(0); self.bits.fill(false); self.blocks.fill(Block::default()); self.scans = 0; }

    // Validation at load time bounds all stack accesses. No allocation during scan.
    pub fn scan(&mut self, inputs: u64) -> u64 { self.scan_ms(inputs, 10) }

    pub fn watch(&self) -> ([u64; 5], [(bool, u32); 64]) {
        let mut memory = [0u64; 5];
        for (i, bit) in self.bits[128..].iter().enumerate() {
            memory[i/64] |= (*bit as u64) << (i%64);
        }
        (memory, self.blocks.map(|b| (b.q, b.value)))
    }

    pub fn value(&self, id: usize) -> Option<u32> {
        self.blocks.get(id).map(|b| b.value)
    }

    pub fn scan_ms(&mut self, inputs: u64, dt: u32) -> u64 {
        for (i, bit) in self.bits[..64].iter_mut().enumerate() { *bit = inputs & (1u64 << i) != 0; }
        let mut stack = [false; 64];
        let mut sp = 0usize;
        for &op in &self.code {
            match op {
                Op::Call(kind, id, preset) => {
                    self.blocks[id].update(kind, stack[0], stack[1], preset, dt);
                    sp = 0;
                }
                Op::Output(id) => { stack[sp] = self.blocks[id].q; sp += 1; }
                Op::Load(i) => { stack[sp] = self.bits[i]; sp += 1; }
                Op::Const(v) => { stack[sp] = v; sp += 1; }
                Op::Not => stack[sp-1] = !stack[sp-1],
                Op::And | Op::Or => {
                    sp -= 1;
                    let (a,b) = (stack[sp-1],stack[sp]);
                    stack[sp-1] = if matches!(op, Op::And) { a && b } else { a || b };
                }
                Op::Store(i) => { self.bits[i] = stack[0]; sp = 0; }
            }
        }
        self.scans += 1;
        let mut outputs = 0u64;
        for i in 0..64 { if self.bits[64+i] { outputs |= 1u64 << i; } }
        outputs
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn latch() {
        let mut c = Cpu::load("I0 M0 OR I1 NOT AND =M0 M0 =Q0").unwrap();
        assert_eq!([c.scan(1), c.scan(0), c.scan(2)], [1,1,0]);
        c.scan(1);
        c.reset();
        assert_eq!(c.scan(0),0);
    }
    #[test]
    fn invalid() {
        for s in ["I0 =I1","I64 =Q0","AND","I0 I1 =Q0","I0",""] {
            assert!(Cpu::load(s).is_err());
        }
    }
}
