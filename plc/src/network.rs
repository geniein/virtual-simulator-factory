// Line protocol for the local simulator. The socket never runs on the scan thread.
use crate::industrial::{self, Protocol, Session, Shared};
use std::io::{self, BufRead, BufReader, Write};
use std::net::TcpListener;
use std::sync::mpsc::{self, SyncSender};
use std::thread;
use std::time::{Duration, Instant};
use crate::Cpu;

fn decode(hex: &str) -> Option<Vec<u8>> {
    if hex.len() % 2 != 0 || !hex.bytes().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    (0..hex.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).ok())
        .collect()
}
struct Controller {
    tx: SyncSender<Request>,
    mem: Shared,
}
impl Clone for Controller {
    fn clone(&self) -> Self {
        Self {
            tx: self.tx.clone(),
            mem: self.mem.clone(),
        }
    }
}

type Watch = ([u64; 5], [(bool, u32); 64]);
type Image = (
    u64,
    u64,
    u64,
    u64,
    &'static str,
    Option<Watch>,
    Option<[u8; 96]>,
);
struct Request {
    speed: Option<u32>,
    mask: u64,
    value: u64,
    fault: Option<&'static str>,
    watch: bool,
    read_data: bool,
    locked: Option<bool>,
    reply: SyncSender<Image>,
}

/// Keep this owner alive while an embedded service uses the CPU image.
pub struct Runtime(Controller);
impl Runtime {
    pub fn new(cpu: Cpu) -> Self { Self(controller(cpu)) }
    pub fn image(&self) -> Shared { self.0.mem.clone() }
}

fn controller(mut cpu: Cpu) -> Controller {
    let mem = Shared::default();
    let image = mem.clone();
    let (tx, rx) = mpsc::sync_channel::<Request>(32);
    thread::spawn(move || {
        let period = Duration::from_millis(10);
        let mut last = Instant::now();
        let mut due = last + period;
        let mut missed = 0u64;

        let mut fault = "";
        let mut speed = 10u32;
        let mut fraction = 0u64;
        loop {
            thread::sleep(due.saturating_duration_since(Instant::now()));
            let now = Instant::now();
            let dt = now.duration_since(last).as_millis().min(u32::MAX as u128) as u32;
            last += Duration::from_millis(dt.into());
            let mut state = image.lock().unwrap();
            let request = match rx.try_recv() {
                Ok(req) => {
                    if let Some(rate) = req.speed {
                        speed = rate;
                    }
                    if let Some(next) = req.fault {
                        fault = next;
                    }
                    if let Some(locked) = req.locked {
                        state.locked = locked
                    }
                    state.inputs = (state.inputs & !req.mask) | (req.value & req.mask);
                    Some(req)
                }
                Err(mpsc::TryRecvError::Empty) => None,
                Err(mpsc::TryRecvError::Disconnected) => break,
            };
            state.fault = !fault.is_empty();
            let inputs = state.inputs;
            cpu.data = state.data;
            let sensed = match fault {
                "STUCK_ON" => inputs | 1,
                "STUCK_OFF" => inputs & !1,
                _ => inputs,
            };
            let q = if fault == "CPU_STOP" {
                0
            } else {
                let scaled = u64::from(dt) * u64::from(speed) + fraction;
                fraction = scaled % 10;
                cpu.scan_ms(sensed, (scaled / 10).min(u32::MAX as u64) as u32)
            };
            state.outputs = q;
            state.sensed = sensed;
            drop(state);
            due += period;
            if Instant::now() >= due {
                missed += 1;
                due = Instant::now() + period;
            }
            if let Some(req) = request {
                let _ = req.reply.try_send((
                    cpu.scans,
                    sensed,
                    q,
                    missed,
                    fault,
                    req.watch.then(|| cpu.watch()),
                    req.read_data.then_some(cpu.data),
                ));
            }
        }
    });
    Controller { tx, mem }
}

fn serve(reader: impl BufRead, mut writer: impl Write, tx: Controller) -> io::Result<()> {
    let mut stream = reader;
    let mut ports = std::collections::HashMap::new();
    let mut sessions = std::collections::HashMap::new();
    let mut serial = 0u32;
    loop {
        let mut line = String::new();
        if std::io::Read::take(&mut stream, 16500).read_line(&mut line)? == 0 {
            break;
        }
        if !line.ends_with('\n') {
            break;
        }
        let fields: Vec<_> = line.split_whitespace().collect();
        // Control-channel operations do not occupy a scan request slot.
        let response = match &fields[..] {
            ["OPEN", kind, host, port, base] => {
                let result = Protocol::parse(kind, base)
                    .zip(port.parse::<u16>().ok())
                    .and_then(|(p, n)| industrial::listen(p, host, n, tx.mem.clone()).ok());
                if let Some(listener) = result {
                    serial += 1;
                    let port = listener.port;
                    ports.insert(serial, listener);
                    Some(format!("OK {serial} {port}"))
                } else {
                    Some("ERR bind".into())
                }
            }
            ["CLOSE", id] => {
                ports.remove(&id.parse::<u32>().unwrap_or(0));
                Some("OK".into())
            }
            ["FRAME", kind, base, hex] if std::env::args().nth(2).as_deref() == Some("--pipe") => {
                let reply = Protocol::parse(kind, base)
                    .zip(decode(hex))
                    .and_then(|(p, b)| {
                        let s = sessions
                            .entry(kind.to_string())
                            .or_insert_with(Session::default);
                        s.frame(&p, &b, &tx.mem)
                    });
                Some(match reply {
                    Some(b) => format!(
                        "OK {}",
                        b.iter().map(|c| format!("{c:02x}")).collect::<String>()
                    ),
                    None => "ERR frame".into(),
                })
            }
            ["PATCH", offset, hex] => {
                let ok = offset
                    .parse::<usize>()
                    .ok()
                    .zip(decode(hex))
                    .is_some_and(|(pos, b)| tx.mem.lock().unwrap().patch(pos, &b).is_ok());
                Some(if ok { "OK" } else { "ERR patch" }.into())
            }
            ["LOCK", v] if *v == "0" || *v == "1" => {
                tx.mem.lock().unwrap().locked = *v == "1";
                Some("OK".into())
            }
            _ => None,
        };
        if let Some(text) = response {
            writeln!(writer, "{text}")?;
            writer.flush()?;
            continue;
        }
        let fault = match &fields[..] {
            ["FAULT", "DROP"] => break,
            ["FAULT", "CPU_STOP"] => Some("CPU_STOP"),
            ["FAULT", "STUCK_ON"] => Some("STUCK_ON"),
            ["FAULT", "STUCK_OFF"] => Some("STUCK_OFF"),
            ["FAULT", "CLEAR"] => Some(""),
            _ => None,
        };
        // Tenths of normal speed; legacy three-field writes retain the previous speed.
        let speed = match &fields[..] {
            ["WRITE", _, _, rate] | ["SCAN", _, rate, _] => rate
                .parse::<u32>()
                .ok()
                .filter(|v| matches!(v, 5 | 10 | 20 | 50 | 100)),
            _ => None,
        };
        let data = match &fields[..] {
            ["DATA", hex] if hex.len() == 192 && hex.bytes().all(|c| c.is_ascii_hexdigit()) => {
                let mut buf = [0u8; 96];
                for (i, byte) in buf.iter_mut().enumerate() {
                    *byte = u8::from_str_radix(&hex[i * 2..i * 2 + 2], 16).unwrap();
                }
                Some(buf)
            }
            _ => None,
        };
        if let Some(bytes) = data {
            tx.mem.lock().unwrap().data = bytes;
        }
        let pair = match &fields[..] {
            ["SCAN", v, _, lock] if speed.is_some() && matches!(*lock, "0" | "1") => {
                v.parse::<u16>().ok().map(|v| (65535, v as u64))
            }
            ["WRITE", m, v, _] if speed.is_some() => {
                m.parse::<u64>().ok().zip(v.parse::<u64>().ok())
            }
            _ if fault.is_some() => Some((0, 0)),
            _ if data.is_some() => Some((0, 0)),
            ["WATCHDATA"] | ["WATCH"] | ["READ"] => Some((0u64, 0u64)),
            ["WRITE", m, v] => m.parse::<u64>().ok().zip(v.parse::<u64>().ok()),
            _ => None,
        };
        if let Some((mask, value)) = pair.filter(|(m, v)| v & !m == 0) {
            let (reply, rx) = mpsc::sync_channel(1);
            if tx
                .tx
                .try_send(Request {
                    speed,
                    mask,
                    value,
                    watch: matches!(fields[0], "WATCH" | "WATCHDATA"),
                    read_data: matches!(fields[0], "WATCHDATA" | "SCAN"),
                    locked: if fields[0] == "SCAN" {
                        Some(fields[3] == "1")
                    } else {
                        None
                    },
                    reply,
                    fault,
                })
                .is_err()
            {
                break;
            }
            let Ok((scans, i, q, missed, status, watch, data)) =
                rx.recv_timeout(Duration::from_secs(1))
            else {
                break;
            };
            write!(writer, "STATE {scans} {i} {q} {missed}")?;
            if !status.is_empty() {
                write!(writer, " {status}")?;
            }
            if let Some((memory, blocks)) = watch {
                write!(writer, " |")?;
                for word in memory {
                    write!(writer, " {word}")?;
                }
                for (q, value) in blocks {
                    write!(writer, " {}:{value}", q as u8)?;
                }
            }
            if fields[0] == "SCAN" {
                write!(writer, " | -")?;
            }
            if let Some(buf) = data {
                write!(writer, " | ")?;
                for byte in buf {
                    write!(writer, "{byte:02x}")?;
                }
            }
            writeln!(writer)?;
        } else {
            writeln!(writer, "ERR invalid request")?;
        }
        writer.flush()?;
    }
    Ok(())
}

pub fn start(cpu: Cpu, endpoint: &str) -> io::Result<()> {
    let tx = controller(cpu);
    let args: Vec<_> = std::env::args().skip(3).collect();
    let mut endpoints = Vec::new();
    for group in args.chunks(5) {
        let [flag, kind, host, port, base] = group else {
            return Err(io::Error::other("expected --serve KIND HOST PORT BASE"));
        };
        if flag != "--serve" {
            return Err(io::Error::other("expected --serve"));
        }
        let p = Protocol::parse(kind, base)
            .ok_or_else(|| io::Error::other("invalid protocol or base"))?;
        let server = industrial::listen(
            p,
            host,
            port.parse().map_err(|_| io::Error::other("bad port"))?,
            tx.mem.clone(),
        )?;
        eprintln!("VSF {kind} listening on {host}:{}", server.port);
        endpoints.push(server);
    }
    if endpoint == "--standalone" {
        if endpoints.is_empty() {
            return Err(io::Error::other("at least one --serve is required"));
        }
        loop {
            thread::park()
        }
    }
    if endpoint == "--pipe" {
        return serve(io::stdin().lock(), io::stdout(), tx);
    }
    let port = endpoint
        .parse::<u16>()
        .map_err(|_| io::Error::other("invalid port"))?;
    let listener = TcpListener::bind(("127.0.0.1", port))?;
    eprintln!("VSF PLC listening on {}", listener.local_addr()?);
    // A managed CPU belongs to its parent process. Exit on control pipe EOF.
    if port == 0 {
        thread::spawn(|| {
            let _ = io::stdin().read_line(&mut String::new());
            std::process::exit(0);
        });
    }
    for socket in listener.incoming() {
        let socket = socket?;
        socket.set_nodelay(true)?;
        socket.set_read_timeout(Some(Duration::from_secs(10)))?;
        socket.set_write_timeout(Some(Duration::from_secs(2)))?;
        let reader = BufReader::new(socket.try_clone()?);
        let client = tx.clone();
        thread::spawn(move || {
            let _ = serve(reader, socket, client);
        });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn masked_io() {
        let tx = controller(Cpu::load("I0 I63 AND =Q0").unwrap());
        let mut result = Vec::new();
        serve(
            &b"WRITE 1 1\nWRITE 9223372036854775808 9223372036854775808\nWRITE 1 2\nREAD\n"[..],
            &mut result,
            tx,
        )
        .unwrap();
        let raw = String::from_utf8(result).unwrap();
        let lines: Vec<_> = raw.lines().collect();
        assert!(lines[0].contains(" 1 0 "));
        assert!(lines[1].contains(" 9223372036854775809 1 "));
        assert!(lines[2].starts_with("ERR"));
        assert!(lines[3].contains(" 9223372036854775809 1 "));
    }
}
