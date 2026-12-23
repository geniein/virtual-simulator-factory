// Independent loopback device servers. Each connection has its own subscription and ACK state.
use std::{
    collections::VecDeque,
    io::{self, BufRead, BufReader, Write},
    net::TcpListener,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex,
    },
    thread,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
type Output = Box<dyn Write + Send>;
struct Client {
    out: Output,
    phase: u8,
    pending: bool,
    no_ack: bool,
    queue: VecDeque<String>,
}
type Peer = Arc<Mutex<Client>>;
// Controller state is shared across the simulator and all integrator sessions.
#[derive(Default)]
struct Tool {
    disabled: bool,
    selected: usize,
    vin: Option<String>,
}
const TARGETS: [u64; 4] = [0, 2500, 3000, 4000];
impl Tool {
    fn command(&mut self, mid: &str, body: &str) -> String {
        match mid {
            "0018" if body.len() == 3 && body.bytes().all(|b| b.is_ascii_digit()) => {
                let id = body.parse::<usize>().unwrap();
                if id >= TARGETS.len() {
                    return frame("0004", "001802");
                }
                self.selected = id;
            }
            "0042" | "0043" if body.is_empty() => self.disabled = mid == "0042",
            "0050"
                if (1..=25).contains(&body.len())
                    && body.bytes().all(|b| b.is_ascii_graphic() || b == b' ') =>
            {
                let vin = body.trim();
                if vin.is_empty() {
                    return frame("0004", "005001");
                }
                self.vin = Some(vin.to_string());
            }
            _ => return frame("0004", &format!("{mid}01")),
        }
        frame("0005", mid)
    }
}
#[derive(Default)]
struct TextControl {
    remote: bool,
    owner: Option<Peer>,
    request: Option<String>,
    program: usize,
    off: bool,
    fault: String,
}
struct Device {
    managed: bool,
    text: Mutex<TextControl>,
    tool: Mutex<Tool>,
    kind: &'static str,
    clients: Mutex<Vec<Peer>>,
    count: AtomicU64,
}
fn frame(mid: &str, body: &str) -> String {
    format!("{:04}{mid}001         {body}\0", 20 + body.len())
}
// UTC civil date from days since 1970, using Gregorian 400-year eras.
fn timestamp(t: u64) -> String {
    let z = t / 86400 + 719468;
    let d = z % 146097;
    let y = (d - d / 1460 + d / 36524 - d / 146096) / 365;
    let day = d - (365 * y + y / 4 - y / 100);
    let m = (5 * day + 2) / 153;
    let year = y + z / 146097 * 400 + u64::from(m >= 10);
    format!(
        "{year:04}-{:02}-{:02}:{:02}:{:02}:{:02}",
        (m + 2) % 12 + 1,
        day - (153 * m + 2) / 5 + 1,
        t / 3600 % 24,
        t / 60 % 60,
        t % 60
    )
}
#[derive(Clone, Copy)]
struct Batch {
    target: u64,
    count: u64,
    step: u64,
    ng: bool,
}

fn result(vin: &str, n: u64, r: u64, ts: u64, fault: &str, batch: Batch) -> String {
    let Batch {
        target,
        count,
        step,
        ng,
    } = batch;
    let torque = if fault == "HIGH" {
        target + 950
    } else if fault == "LOW" || ng {
        target - 700 + r % 190
    } else {
        target - 300 + r % 601
    };
    let ok = (target - 500..=target + 500).contains(&torque);
    let date = timestamp(ts);
    let flag = u8::from(ok).to_string();
    let fields = [
        "0001".into(),
        "01".into(),
        format!("{:<25}", "VSF"),
        format!("{vin:<25}"),
        "01".into(),
        format!(
            "{:03}",
            TARGETS.iter().position(|&t| t == target).unwrap_or(1)
        ),
        format!("{count:04}"),
        format!("{step:04}"),
        flag.clone(),
        if fault == "HIGH" { "2".into() } else { flag },
        "1".into(),
        format!("{:06}", target - 500),
        format!("{:06}", target + 500),
        format!("{target:06}"),
        format!("{torque:06}"),
        "00090".into(),
        "00150".into(),
        "00120".into(),
        format!("{:05}", 100 + r / 31 % 41),
        date.clone(),
        date,
        if step == count && ok {
            "1".into()
        } else {
            "0".into()
        },
        format!("{:010}", n % 10000000000),
    ];
    let body = fields
        .iter()
        .enumerate()
        .map(|(i, v)| format!("{:02}{v}", i + 1))
        .collect::<String>();
    frame("0061", &body)
}
impl Device {
    fn trigger(&self, request: &str, fault: &str) -> Result<(), &'static str> {
        let (request, rate) = match request.rsplit_once("|NG=") {
            Some((body, value)) => match value.parse::<u64>() {
                Ok(rate) if rate <= 10000 => (body, rate),
                _ => return Err("01"),
            },
            None => (request, 500),
        };
        let mut fields = request.split('|');
        let vin = fields.next().unwrap_or_default();
        let mut batch = Batch {
            target: 2500,
            count: 1,
            step: 1,
            ng: false,
        };
        let mut inspection = "";
        let mut threshold = 9000;
        if let Some(param) = fields.next() {
            match self.kind {
                "tightening" => {
                    let Ok(target) = param.parse::<u64>() else {
                        return Err("01");
                    };
                    let Some(count) = fields.next().and_then(|v| v.parse::<u64>().ok()) else {
                        return Err("01");
                    };
                    let Some(step) = fields.next().and_then(|v| v.parse::<u64>().ok()) else {
                        return Err("01");
                    };
                    if !(1000..=90000).contains(&target)
                        || !(1..=9999).contains(&count)
                        || !(1..=count).contains(&step)
                    {
                        return Err("01");
                    }
                    batch = Batch {
                        target,
                        count,
                        step,
                        ng: false,
                    };
                }
                "vision" => {
                    inspection = param;
                    threshold = match param {
                        "GENERAL" => 9000,
                        "OPTION" => 9300,
                        "HV" => 9600,
                        _ => return Err("01"),
                    };
                    if let Some(value) = fields.next() {
                        let Ok(percent) = value.parse::<u64>() else {
                            return Err("01");
                        };
                        if !(61..=100).contains(&percent) {
                            return Err("01");
                        }
                        threshold = percent * 100;
                    }
                }
                _ => return Err("01"),
            }
            if fields.next().is_some() {
                return Err("01");
            }
        }
        if fault == "SILENT" {
            return Ok(());
        }
        if fault == "DELAY" {
            thread::sleep(Duration::from_millis(1600));
        }
        if vin.len() > 25
            || !vin
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        {
            return Err("01");
        }
        let registered = if self.kind == "tightening" {
            let mut tool = self.tool.lock().unwrap();
            if tool.disabled {
                return Err("04");
            }
            if tool.selected != 0 {
                let torque = TARGETS[tool.selected];
                if request.contains('|') && torque != batch.target {
                    return Err("03");
                }
                batch.target = torque;
            }
            if let Some(expected) = tool.vin.as_deref() {
                if !vin.is_empty() && expected != vin {
                    return Err("08");
                }
            }
            tool.vin.take()
        } else {
            None
        };
        let n = self.count.fetch_add(1, Ordering::Relaxed) + 1;
        let vin = if let Some(v) = registered {
            v
        } else if vin.is_empty() {
            format!("VSF{n:06}")
        } else {
            vin.to_owned()
        };
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default();
        let r = (now.as_nanos() as u64 ^ n).wrapping_mul(0x9e3779b97f4a7c15) >> 24;
        let ng = r % 10000 < rate;
        batch.ng = ng;
        let msg = match self.kind {
            "barcode" if fault == "NOREAD" => "NOREAD\r".into(),
            "barcode" if fault == "WRONG" => "WRONG-VIN\r".into(),
            "vision" if fault == "CAMERA" => format!("ERR,{vin},0\r"),
            "barcode" => format!("{vin}\r"),
            "vision" => {
                let score = if fault == "NG" || ng {
                    6000 + r % (threshold - 6000)
                } else {
                    threshold + r % (10001 - threshold)
                };
                format!(
                    "{},{vin},{:.2}{}{}\r",
                    if score >= threshold { "OK" } else { "NG" },
                    score as f64 / 100.,
                    if inspection.is_empty() { "" } else { "," },
                    inspection
                )
            }
            _ => result(&vin, n, r, now.as_secs(), fault, batch),
        };
        let peers = self.clients.lock().unwrap().clone();
        for peer in peers {
            let mut p = peer.lock().unwrap();
            if self.kind == "tightening" {
                if p.phase != 2 {
                    continue;
                }
                if p.pending {
                    if p.queue.len() < 128 {
                        p.queue.push_back(msg.clone());
                    } else {
                        p.queue.clear();
                        p.phase = 1;
                        p.pending = false;
                        let _ = p.out.write_all(frame("0004", "006001").as_bytes());
                    }
                    continue;
                }
                p.pending = !p.no_ack;
            }
            let _ = p.out.write_all(msg.as_bytes()).and_then(|_| p.out.flush());
        }
        Ok(())
    }
    // VSF profile. The plant arms a VIN; the external peer sends only a trigger.
    fn text_command(&self, peer: &Peer, raw: &str) -> io::Result<()> {
        fn reply(peer: &Peer, line: &str) -> io::Result<()> {
            let mut c = peer.lock().unwrap();
            write!(c.out, "{line}\r")?;
            c.out.flush()
        }
        let camera = self.kind == "vision";
        let mut state = self.text.lock().unwrap();
        let line = raw.trim();
        if self.managed
            && matches!(line, "REMOTE" | "LOCAL")
            && state.owner.as_ref().map_or(true, |p| Arc::ptr_eq(p, peer))
        {
            state.owner = Some(peer.clone());
            state.remote = line == "REMOTE";
            state.request = None;
            return reply(peer, line);
        }
        let owner = state.owner.as_ref().is_some_and(|p| Arc::ptr_eq(p, peer));
        if owner && state.remote {
            if line == "DISARM" {
                state.request = None;
                return Ok(());
            }
            if let Some(request) = line.strip_prefix("ARM ") {
                state.request = Some(request.to_string());
                return Ok(());
            }
        }
        if line == "RESET" {
            state.fault.clear();
            state.off = false;
            if let Some(client) = &state.owner {
                reply(client, "CLEARED")?;
            }
            return reply(peer, "OK,RESET");
        }
        if camera && line == "PR" {
            return reply(peer, &format!("PR,{:03}", state.program));
        }
        if camera && line.starts_with("PW,") {
            let program = match &line[3..] {
                "000" => 0,
                "001" => 1,
                "002" => 2,
                "003" => 3,
                _ => return reply(peer, "ER,PW,02"),
            };
            state.program = program;
            return reply(peer, "OK,PW");
        }
        if !camera && line == "LOFF" {
            state.off = true;
            return reply(peer, "OK,LOFF");
        }
        let (cmd, args) = line.split_once(' ').unwrap_or((line, ""));
        let expected = if camera { "TRG" } else { "SCAN" };
        if cmd != expected && !(!camera && cmd == "LON") {
            let label = if !cmd.is_empty()
                && cmd.len() <= 32
                && cmd.bytes().all(|b| b.is_ascii_alphanumeric())
            {
                cmd
            } else {
                "CMD"
            };
            return reply(peer, &format!("ER,{label},01"));
        }
        if cmd == "LON" {
            if !args.is_empty() {
                return reply(peer, "ER,LON,02");
            }
            state.off = false;
        }
        if state.off {
            return reply(peer, &format!("ER,{cmd},06"));
        }
        let mut request = if state.remote {
            if !args.is_empty() {
                return reply(peer, &format!("ER,{cmd},02"));
            }
            let Some(req) = &state.request else {
                return reply(peer, &format!("ER,{cmd},06"));
            };
            req.clone()
        } else {
            args.to_owned()
        };
        if camera && state.program != 0 {
            let mode = ["", "GENERAL", "OPTION", "HV"][state.program];
            if let Some(current) = request.split('|').nth(1).filter(|p| !p.starts_with("NG=")) {
                if current != mode {
                    return reply(peer, "ER,TRG,07");
                }
            } else {
                let end = request.find("|NG=").unwrap_or(request.len());
                request.insert_str(end, &format!("|{mode}"));
            }
        }
        if state.remote {
            if let Some(client) = &state.owner {
                reply(client, "BUSY")?;
            }
            state.request = None;
        }
        let fault = state.fault.clone();
        drop(state);
        if self.trigger(&request, &fault).is_err() {
            reply(peer, &format!("ER,{cmd},02"))?;
        }
        Ok(())
    }
    fn serve(&self, mut input: impl BufRead, out: Output) -> io::Result<()> {
        let peer = Arc::new(Mutex::new(Client {
            out,
            phase: 0,
            pending: false,
            no_ack: false,
            queue: VecDeque::new(),
        }));
        self.clients.lock().unwrap().push(peer.clone());
        let mut fault = String::new();
        let res = (|| loop {
            let mut buf = Vec::new();
            let op = self.kind == "tightening";
            let end = if op { 0 } else { 13 };
            use std::io::Read;
            if (&mut input).take(4096).read_until(end, &mut buf)? == 0
                || buf.pop() != Some(end)
                || !buf.is_ascii()
            {
                return Ok(());
            }
            let raw = std::str::from_utf8(&buf).unwrap();
            let raw = if op {
                raw
            } else {
                raw.trim_start_matches('\n')
            };
            if op
                && (raw.len() < 20
                    || raw[..4].parse::<usize>() != Ok(raw.len())
                    || !raw[..8].bytes().all(|b| b.is_ascii_digit()))
            {
                return Ok(());
            }
            if op && !matches!(&raw[8..11], "001" | "000" | "   ") {
                let mut p = peer.lock().unwrap();
                p.out
                    .write_all(frame("0004", &format!("{}97", &raw[4..8])).as_bytes())?;
                p.out.flush()?;
                continue;
            }
            // VSF control extension, scoped to the simulator connection.
            let control = if op
                && raw.len() >= 20
                && &raw[4..8] == "9001"
                && raw[..4].parse() == Ok(raw.len())
            {
                Some(&raw[20..])
            } else if !op {
                raw.strip_prefix("FAULT ")
            } else {
                None
            };
            if let Some(code) = control {
                if code == "DROP" {
                    return Ok(());
                }
                if matches!(
                    code,
                    "CLEAR"
                        | "LOW"
                        | "HIGH"
                        | "DELAY"
                        | "SILENT"
                        | "NOREAD"
                        | "WRONG"
                        | "CAMERA"
                        | "NG"
                ) {
                    fault = code.to_owned();
                    if !op {
                        self.text.lock().unwrap().fault = fault.clone();
                    }
                    let ack = if op {
                        frame("9002", code)
                    } else {
                        format!("FAULT {code}\r")
                    };
                    let mut p = peer.lock().unwrap();
                    p.out.write_all(ack.as_bytes())?;
                    p.out.flush()?;
                } else {
                    let mut p = peer.lock().unwrap();
                    let err = if op {
                        frame("0004", "900101")
                    } else {
                        "ER,FAULT,02\r".into()
                    };
                    p.out.write_all(err.as_bytes())?;
                    p.out.flush()?;
                }
                continue;
            }
            if !op {
                self.text_command(&peer, raw)?;
                continue;
            }
            let mid = &raw[4..8];
            let mut p = peer.lock().unwrap();
            let reply = match mid {
                "0018" | "0042" | "0043" | "0050" if p.phase > 0 => {
                    self.tool.lock().unwrap().command(mid, &raw[20..])
                }
                "0018" | "0042" | "0043" | "0050" => frame("0004", &format!("{mid}01")),
                _ if !matches!(
                    mid,
                    "0001" | "0003" | "0060" | "0062" | "0063" | "9999" | "9000"
                ) =>
                {
                    frame("0004", &format!("{mid}99"))
                }
                _ if mid != "9000" && raw.len() != 20 => frame("0004", &format!("{mid}01")),
                "0001" => {
                    p.queue.clear();
                    p.phase = 1;
                    p.pending = false;
                    frame("0002", &format!("010001020103{:<25}", "VSF"))
                }
                "0060" if p.phase == 2 => frame("0004", "006009"),
                "0063" if p.phase != 2 => frame("0004", "006310"),
                "0063" => {
                    p.phase = 1;
                    p.pending = false;
                    p.queue.clear();
                    frame("0005", "0063")
                }
                "0060" if !matches!(raw.as_bytes()[11], b'0' | b'1' | b' ') => {
                    frame("0004", "006001")
                }
                "0060" if p.phase == 1 => {
                    p.no_ack = raw.as_bytes()[11] == b'1';
                    p.phase = 2;
                    frame("0005", "0060")
                }
                "0062" if p.pending => match p.queue.pop_front() {
                    Some(next) => next,
                    None => {
                        p.pending = false;
                        continue;
                    }
                },
                "9999" => frame(mid, ""),
                "0003" => return Ok(()),
                "9000" if p.phase == 2 && !p.pending => {
                    drop(p);
                    let Err(code) = self.trigger(raw[20..].trim(), &fault) else {
                        continue;
                    };
                    p = peer.lock().unwrap();
                    frame("0004", &format!("9000{code}"))
                }
                _ => frame("0004", &format!("{mid}01")),
            };
            p.out.write_all(reply.as_bytes())?;
            p.out.flush()?;
        })();
        {
            let mut state = self.text.lock().unwrap();
            if state.owner.as_ref().is_some_and(|p| Arc::ptr_eq(p, &peer)) {
                state.owner = None;
                state.request = None;
            }
        }
        self.clients
            .lock()
            .unwrap()
            .retain(|v| !Arc::ptr_eq(v, &peer));
        res
    }
}
pub fn run(kind: &'static str) -> io::Result<()> {
    let device = Arc::new(Device {
        kind,
        tool: Mutex::new(Tool::default()),
        managed: std::env::args().any(|arg| matches!(arg.as_str(), "--managed" | "--pipe")),
        text: Mutex::new(TextControl::default()),
        clients: Mutex::new(vec![]),
        count: AtomicU64::new(0),
    });
    let args: Vec<_> = std::env::args().collect();
    let endpoint = args.get(1).map(String::as_str).unwrap_or(match kind {
        "barcode" => "9201",
        "vision" => "9202",
        _ => "4560",
    });
    if endpoint == "--pipe" {
        return device.serve(io::stdin().lock(), Box::new(io::stdout()));
    }
    let port = endpoint
        .parse::<u16>()
        .map_err(|_| io::Error::other("invalid port"))?;
    let server = TcpListener::bind(("127.0.0.1", port))?;
    println!("READY {}", server.local_addr()?.port());
    io::stdout().flush()?;
    if args.iter().any(|v| v == "--managed") {
        thread::spawn(|| {
            let _ = io::stdin().read_line(&mut String::new());
            std::process::exit(0)
        });
    }
    if let Some(ms) = args
        .get(2)
        .and_then(|v| v.parse::<u64>().ok())
        .filter(|x| *x >= 100)
    {
        let dev = device.clone();
        thread::spawn(move || loop {
            thread::sleep(Duration::from_millis(ms));
            let _ = dev.trigger("", "");
        });
    }
    for conn in server.incoming() {
        let socket = conn?;
        socket.set_write_timeout(Some(Duration::from_secs(1)))?;
        let out = socket.try_clone()?;
        let dev = device.clone();
        thread::spawn(move || {
            let _ = dev.serve(BufReader::new(socket), Box::new(out));
        });
    }
    Ok(())
}
