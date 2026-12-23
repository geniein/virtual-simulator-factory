// Shared process image. Network workers never run in the scan thread.
mod cip;
mod mc;
mod modbus;
mod s7;
use std::{
    io::{self, Read, Write},
    net::{Ipv4Addr, TcpListener, TcpStream},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    thread,
    time::Duration,
};
type Bytes = Vec<u8>;
type Result<T> = std::result::Result<T, u8>;
pub type Shared = Arc<Mutex<Image>>;
pub struct Image {
    pub inputs: u64,
    pub sensed: u64,
    pub outputs: u64,
    pub data: [u8; 96],
    pub locked: bool,
    pub fault: bool,
}
impl Default for Image {
    fn default() -> Self {
        Self {
            inputs: 0,
            sensed: 0,
            outputs: 0,
            data: [0; 96],
            locked: false,
            fault: false,
        }
    }
}
pub fn mask(n: usize) -> u64 {
    u64::MAX >> (64 - n)
}
impl Image {
    fn permit(&self) -> Result<()> {
        if self.locked || self.fault {
            Err(6)
        } else {
            Ok(())
        }
    }
    fn bits(&self, k: u8) -> u64 {
        match k {
            b'I' => self.sensed,
            b'Q' => self.outputs,
            _ => self.inputs >> 16,
        }
    }
    pub fn set(&mut self, pos: usize, n: usize, v: u64) -> Result<()> {
        self.permit()?;
        if n == 0 || pos + n > 48 {
            return Err(2);
        }
        if v > mask(n) {
            return Err(3);
        }
        let shift = pos + 16;
        self.inputs = (self.inputs & !(mask(n) << shift)) | (v << shift);
        Ok(())
    }
    pub fn patch(&mut self, pos: usize, b: &[u8]) -> Result<()> {
        fn boundary(i: usize) -> bool {
            match i {
                0..=16 => i % 2 == 0,
                17..=48 => i % 4 == 0,
                72 | 96 => true,
                _ => false,
            }
        }
        if !boundary(pos) || b.is_empty() || !boundary(pos + b.len()) {
            return Err(2);
        }
        let mut next = self.data;
        next[pos..pos + b.len()].copy_from_slice(b);
        for f in next[32..48].chunks_exact(4) {
            if !f32::from_be_bytes(f.try_into().unwrap()).is_finite() {
                return Err(3);
            }
        }
        for s in next[48..].chunks_exact(24) {
            let n = s.iter().position(|&v| v == 0).unwrap_or(24);
            if std::str::from_utf8(&s[..n]).is_err() || s[n..].iter().any(|&v| v != 0) {
                return Err(3);
            }
        }
        self.data = next;
        Ok(())
    }
    pub fn write(&mut self, pos: usize, b: &[u8]) -> Result<()> {
        self.permit()?;
        self.patch(pos, b)
    }
}
fn le(b: &[u8], i: usize) -> u16 {
    u16::from_le_bytes([b[i], b[i + 1]])
}
fn be(b: &[u8], i: usize) -> u16 {
    u16::from_be_bytes([b[i], b[i + 1]])
}
fn little(b: &[u8]) -> u64 {
    b.iter().rev().fold(0, |n, &v| (n << 8) | u64::from(v))
}
#[derive(Clone, Debug)]
pub enum Protocol {
    Mc(usize),
    S7(u16),
    Cip(String),
    Modbus(usize),
}
impl Protocol {
    pub fn parse(kind: &str, base: &str) -> Option<Self> {
        match kind {
            "mc" => Some(Self::Mc(base.parse().ok().filter(|&v| v <= 16777168)?)),
            "s7" => Some(Self::S7(base.parse().ok().filter(|&v| v > 0)?)),
            "cip" if base == "-" => Some(Self::Cip(String::new())),
            "cip"
                if base.len() <= 24
                    && base.bytes().all(|v| v.is_ascii_alphanumeric() || v == b'_') =>
            {
                Some(Self::Cip(base.to_ascii_lowercase()))
            }
            "modbus" => Some(Self::Modbus(base.parse().ok().filter(|&v| v <= 65472)?)),
            _ => None,
        }
    }
    fn header(&self) -> usize {
        match self {
            Self::Mc(_) => 9,
            Self::S7(_) => 4,
            Self::Cip(_) => 24,
            Self::Modbus(_) => 7,
        }
    }
    fn size(&self, b: &[u8]) -> Option<usize> {
        if b.len() < self.header() {
            return None;
        }
        let n = match self {
            Self::Mc(_) if b[0..2] == [80, 0] => 9 + le(b, 7) as usize,
            Self::S7(_) if b[..2] == [3, 0] => be(b, 2) as usize,
            Self::Cip(_) => 24 + le(b, 2) as usize,
            Self::Modbus(_) if be(b, 2) == 0 && (2..=254).contains(&be(b, 4)) => {
                6 + be(b, 4) as usize
            }
            _ => return None,
        };
        (n >= self.header() && n <= 8192).then_some(n)
    }
}
#[derive(Default)]
pub struct Session {
    iso: bool,
    pdu: usize,
    session: u32,
    ot: u32,
    to: u32,
}
impl Session {
    pub fn frame(&mut self, proto: &Protocol, b: &[u8], mem: &Shared) -> Option<Bytes> {
        if proto.size(b) != Some(b.len()) {
            return None;
        }
        let mut image = mem.lock().ok()?;
        match proto {
            Protocol::Mc(base) => Some(mc::handle(&mut image, b, *base)),
            Protocol::S7(db) => s7::handle(&mut image, b, *db, self),
            Protocol::Cip(prefix) => cip::handle(&mut image, b, prefix, self),
            Protocol::Modbus(base) => Some(modbus::handle(&mut image, b, *base)),
        }
    }
}
pub struct Listener {
    stop: Arc<AtomicBool>,
    worker: Option<thread::JoinHandle<()>>,
    pub port: u16,
}
impl Drop for Listener {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
        if let Some(t) = self.worker.take() {
            let _ = t.join();
        }
    }
}
fn serve(socket: TcpStream, proto: Protocol, mem: Shared, stop: Arc<AtomicBool>) -> io::Result<()> {
    socket.set_nonblocking(false)?;
    socket.set_nodelay(true)?;
    socket.set_read_timeout(Some(Duration::from_millis(500)))?;
    socket.set_write_timeout(Some(Duration::from_secs(2)))?;
    exchange(socket, proto, mem, &stop)
}
fn exchange(
    mut socket: impl Read + Write,
    proto: Protocol,
    mem: Shared,
    stop: &AtomicBool,
) -> io::Result<()> {
    let mut session = Session::default();
    let mut buf = [0u8; 8192];
    let mut pos = 0;
    let mut end = proto.header();
    while !stop.load(Ordering::Acquire) {
        match socket.read(&mut buf[pos..end]) {
            Ok(0) => break,
            Ok(n) => pos += n,
            Err(e)
                if matches!(
                    e.kind(),
                    io::ErrorKind::TimedOut
                        | io::ErrorKind::WouldBlock
                        | io::ErrorKind::Interrupted
                ) =>
            {
                continue
            }
            Err(e) => return Err(e),
        }
        if pos == proto.header() {
            let Some(size) = proto.size(&buf[..pos]) else {
                break;
            };
            end = size
        }
        if pos == end {
            if stop.load(Ordering::Acquire) {
                break;
            }
            let Some(reply) = session.frame(&proto, &buf[..end], &mem) else {
                break;
            };
            if !reply.is_empty() {
                socket.write_all(&reply)?
            }
            pos = 0;
            end = proto.header();
        }
    }
    Ok(())
}
pub fn listen(proto: Protocol, host: &str, port: u16, mem: Shared) -> io::Result<Listener> {
    let ip = host
        .parse::<Ipv4Addr>()
        .ok()
        .filter(Ipv4Addr::is_loopback)
        .ok_or_else(|| io::Error::other("loopback only"))?;
    let listener = TcpListener::bind((ip, port))?;
    let port = listener.local_addr()?.port();
    listener.set_nonblocking(true)?;
    let stop = Arc::new(AtomicBool::new(false));
    let cancel = stop.clone();
    let worker = thread::spawn(move || {
        while !cancel.load(Ordering::Acquire) {
            match listener.accept() {
                Ok((socket, _)) => {
                    if Arc::strong_count(&cancel) > 33 {
                        continue;
                    }
                    let (config, shared, flag) = (proto.clone(), mem.clone(), cancel.clone());
                    thread::spawn(move || {
                        let _ = serve(socket, config, shared, flag);
                    });
                }
                Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(10))
                }
                Err(_) => break,
            }
        }
    });
    Ok(Listener {
        stop,
        worker: Some(worker),
        port,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn hex(s: &str) -> Bytes {
        (0..s.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
            .collect()
    }
    #[test]
    fn fragmented_and_batched_stream() {
        struct Peer {
            incoming: std::io::Cursor<Bytes>,
            sent: Bytes,
            chunk: usize,
        }
        impl Read for Peer {
            fn read(&mut self, b: &mut [u8]) -> io::Result<usize> {
                let len = b.len().min(self.chunk);
                self.incoming.read(&mut b[..len])
            }
        }
        impl Write for Peer {
            fn write(&mut self, b: &[u8]) -> io::Result<usize> {
                self.sent.extend(b);
                Ok(b.len())
            }
            fn flush(&mut self) -> io::Result<()> {
                Ok(())
            }
        }
        for (p, req, reply) in [
            (
                Protocol::Mc(100),
                "500000ffff03000c000a0001040000640000a80100",
                "d00000ffff0300040000000000",
            ),
            (
                Protocol::Modbus(10000),
                "000100000006010327200001",
                "0001000000050103020000",
            ),
            (
                Protocol::S7(1),
                "0300001611e00000000100c1020100c2020102c0010a",
                "0300001611d00001000100c1020100c2020102c0010a",
            ),
            (
                Protocol::Cip(String::new()),
                "650000000000000000000000000000000000000000000000",
                "650000000000000069000000000000000000000000000000",
            ),
        ] {
            for chunk in [1, 3, 4096] {
                let mut socket = Peer {
                    incoming: std::io::Cursor::new(hex(req).repeat(2)),
                    sent: vec![],
                    chunk,
                };
                exchange(
                    &mut socket,
                    p.clone(),
                    Shared::default(),
                    &AtomicBool::new(false),
                )
                .unwrap();
                assert_eq!(socket.sent, hex(reply).repeat(2));
            }
        }
    }
    #[test]
    fn mc_endian_and_atomic_fields() {
        let mut m = Image::default();
        let mut send = |p: &str| mc::handle(&mut m, &hex(&format!("500000ffff0300{p}")), 100);
        assert_eq!(le(&send("10000a00011400006c0000a8020078563412"), 9), 0);
        assert_eq!(le(&send("10000a0001140000740000a80200000048c1"), 9), 0);
        assert_ne!(le(&send("0e000a00011400006c0000a801000000"), 9), 0);
        assert_ne!(le(&send("0d000a00011401000000009c010010"), 9), 0);
        send("0e000a00011401000000009003001010");
        assert_eq!(&send("0c000a0001040100000000900300")[11..], &[16, 16]);
        assert_eq!(m.inputs, 5 << 16);
        assert_eq!(&m.data[16..20], &0x12345678u32.to_be_bytes());
        assert_eq!(&m.data[32..36], &(-12.5f32).to_be_bytes());
    }
    #[test]
    fn s7_db_and_bounds() {
        let mut m = Image::default();
        let mut s = Session::default();
        let mut send = |p: &str| s7::handle(&mut m, &hex(p), 3, &mut s);
        let read = "0300001f02f080320100000003000e00000401120a10020002000184000000";
        assert!(send(read).is_none());
        send("0300001611e00000000100c1020100c2020102c0010a");
        send("0300001902f08032010000000100080000f0000001000103c0");
        assert_eq!(send(read).unwrap()[21], 10);
        assert_eq!(
            send(&read.replace("0184000000", "0384000000")).unwrap()[21],
            255
        );
        assert_eq!(
            send(&read.replace("0184000000", "0384000300")).unwrap()[21],
            5
        );
    }
    #[test]
    fn cip_session_and_tag_scope() {
        let m = Shared::default();
        let p = Protocol::Cip("t_".into());
        let mut s = Session::default();
        let mut reg = vec![0; 28];
        reg[0] = 101;
        reg[2] = 4;
        reg[24] = 1;
        let id = s.frame(&p, &reg, &m).unwrap();
        let mut b=hex("6f0018000000000000000000112233445566778800000000000000000000020000000000b20008004c0291024d300100");
        assert_eq!(s.frame(&p, &b, &m).unwrap()[8], 100);
        b[4..8].copy_from_slice(&id[4..8]);
        let resp = s.frame(&p, &b, &m).unwrap();
        assert_eq!(resp[42], 5);
        assert_eq!(&resp[12..20], &b[12..20]);
    }
    #[test]
    fn native_modbus_word_coil_and_data() {
        let mem = Shared::default();
        let mut s = Session::default();
        let mut send = |p: &str| {
            let mut h = hex("00010000000001");
            h.extend(hex(p));
            let len = h.len() - 6;
            h[5] = len as u8;
            s.frame(&Protocol::Modbus(10000), &h, &mem).unwrap()[7..].to_vec()
        };
        assert_eq!(send("052720ff00"), hex("052720ff00"));
        assert_eq!(send("0127200001"), hex("010101"));
        assert_eq!(send("0327100001"), hex("03020001"));
        assert_eq!(send("0f27200009025501"), hex("0f27200009"));
        assert_eq!(send("0327100001"), hex("03020155"));
        assert_eq!(send("102710000306ffff12348000"), hex("1027100003"));
        assert_eq!(send("0127200030"), hex("0106ffff34120080"));
        assert_eq!(send("062720abcd"), hex("062720abcd"));
        assert_eq!(send("0327200001"), hex("0302abcd"));
        assert_eq!(send("0627280001"), hex("8602"));
        assert_eq!(send("1027300002047f800000"), hex("9003"));
        assert_eq!(send("052710ff00"), hex("8502"));
        mem.lock().unwrap().locked = true;
        assert_eq!(send("0627200000"), hex("8606"));
        assert_eq!(send("0327200001"), hex("0302abcd"));
    }
    #[test]
    fn cross_protocol_same_image() {
        let mem = Shared::default();
        let mut s = Session::default();
        s.frame(
            &Protocol::Mc(100),
            &hex("500000ffff03000e000a0001140000640000a801003412"),
            &mem,
        )
        .unwrap();
        let r = s
            .frame(
                &Protocol::Modbus(10000),
                &hex("000100000006010327200001"),
                &mem,
            )
            .unwrap();
        assert_eq!(be(&r, 9), 0x1234);
    }
}
