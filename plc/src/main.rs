use vsf_plc::network;
use std::{env,fs,io::{self,BufRead,Write},sync::mpsc,thread,time::{Duration,Instant}};
use vsf_plc::Cpu;

fn main() -> Result<(),Box<dyn std::error::Error>> {
    let file = env::args().nth(1).ok_or("usage: vsf-plc program.ir")?;
    let mut cpu = Cpu::load(&fs::read_to_string(file)?)?;
    if let Some(endpoint)=env::args().nth(2){ return Ok(network::start(cpu,&endpoint)?); }
    let (tx,rx) = mpsc::sync_channel(8);
    thread::spawn(move || {
        for line in io::stdin().lock().lines().map_while(Result::ok) {
            if tx.send(line).is_err() { break; }
        }
    });
    let period = Duration::from_millis(10);
    let mut due = Instant::now();
    let mut last = due;
    let mut inputs = 0u64;
    let mut running = false;
    let mut pending = false;
    let mut missed = 0u64;
    let mut previous = 0u64;
    loop {
        if running && Instant::now() >= due {
            let now = Instant::now();
            let dt = now.duration_since(last).as_millis().min(u32::MAX as u128) as u32;
            last += Duration::from_millis(dt.into());
            let outputs = cpu.scan_ms(inputs, dt);
            due += period;
            if Instant::now() >= due {
                missed += 1;
                due = Instant::now() + period;
            }
            if pending || previous != outputs {
                println!("{} {} {} {}",cpu.scans,inputs,outputs,missed);
                io::stdout().flush()?;
                pending = false;
            }
            previous = outputs;
            continue;
        }
        let wait = if running { due.saturating_duration_since(Instant::now()) } else { Duration::from_secs(1) };
        let line = match rx.recv_timeout(wait) {
            Ok(line) => line,
            Err(mpsc::RecvTimeoutError::Timeout) => continue,
            Err(_) if running && pending => { thread::sleep(wait); continue; }
            Err(_) => break,
        };
        match line.trim() {
            "RUN" => { running = true; last = Instant::now(); due = last + period; }
            "STOP" => { running = false; cpu.reset(); inputs=0; previous=0; pending=false; missed=0; println!("0 0 0 0"); }
            "STEP" if !running => {
                let q = cpu.scan(inputs);
                println!("{} {} {} {}",cpu.scans,inputs,q,missed);
                pending = false;
            }
            cmd if cmd.starts_with("IN ") => { inputs=cmd[3..].parse()?; pending=true; }
            _ => return Err("expected RUN, STOP, IN <mask>, or STEP while stopped".into()),
        }
    }
    Ok(())
}
