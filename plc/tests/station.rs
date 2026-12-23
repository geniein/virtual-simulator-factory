use std::process::Command;
use vsf_plc::Cpu;

fn compile(source: &str) -> Cpu {
    let result = Command::new("python3")
        .args(["compile.py", source])
        .output()
        .expect("Python 3 is required");
    assert!(result.status.success(), "{}", String::from_utf8_lossy(&result.stderr));
    Cpu::load(std::str::from_utf8(&result.stdout).unwrap()).unwrap()
}

#[test]
fn ld_and_st_produce_the_same_images() {
    let mut ladder = compile("examples/TR01.xml");
    let mut text = compile("examples/TR01.st");
    for input in 0..128 {
        assert_eq!(ladder.scan(input), text.scan(input));
    }
    for (input, output) in [(97,1),(99,3),(103,5),(111,9),(127,0),(93,0),(125,16)] {
        assert_eq!(ladder.scan(input), output);
    }
}

#[test]
fn qualified_batch_in_both_languages() {
    for file in ["examples/Batch.st","examples/Batch.xml"] {
        let mut cpu = compile(file);
        let sequence = [1,1,1,0,1,1,1,1,1,0,1,1,1,1,0,2];
        let expected = [0,0,0,0,0,0,0,1,1,0,0,0,0,3,2,0];
        for (x,y) in sequence.into_iter().zip(expected) {
            assert_eq!(cpu.scan(x), y, "{file}");
        }
    }
}

#[test]
fn timer_edges_and_variable_elapsed_time() {
    let mut cpu = Cpu::load("I0 TON:0:30 I0 TOF:1:20 I0 TP:2:20 B0 =Q0 B1 =Q1 B2 =Q2").unwrap();
    assert_eq!(cpu.scan_ms(1,90), 6);
    assert_eq!(cpu.scan_ms(1,19), 6);
    assert_eq!(cpu.scan_ms(1,1), 2);
    assert_eq!(cpu.scan_ms(1,10), 3);
    assert_eq!(cpu.value(0), Some(30));
    assert_eq!(cpu.scan_ms(0,50), 2);
    assert_eq!(cpu.scan_ms(0,19), 2);
    assert_eq!(cpu.scan_ms(0,1), 0);
    assert_eq!(cpu.value(0), Some(0));
    assert_eq!(cpu.scan(1), 6);
    assert_eq!(cpu.scan(0), 6);
    assert_eq!(cpu.scan(1), 2); // no pulse retrigger at expiry
    cpu.reset();
    assert_eq!(cpu.scan(0), 0);
}

#[test]
fn count_edges_priority_and_saturation() {
    let mut cpu=Cpu::load("I0 I1 CTU:0:2 I0 I1 CTD:1:2 B0 =Q0 B1 =Q1").unwrap();
    for (input,expected) in [(3,0),(1,0),(0,0),(1,0),(1,0),(0,0),(1,3),(0,3),(1,3)] {
        assert_eq!(cpu.scan(input),expected);
    }
    assert_eq!(cpu.value(0),Some(2));
    assert_eq!(cpu.value(1),Some(0));
    assert_eq!(cpu.scan(2),0);
    assert_eq!(cpu.value(1),Some(2));
}

#[test]
fn edge_instances_and_invalid_code() {
    let mut cpu=Cpu::load("I0 R_TRIG:0:0 I0 F_TRIG:1:0 B0 =Q0 B1 =Q1").unwrap();
    for (x,y) in [(0,0),(1,1),(1,0),(0,2),(0,0)] { assert_eq!(cpu.scan(x),y); }
    for ir in ["I0 CTU:0:3","B0 =Q0","I0 TON:64:2","I0 TP:0:2 I1 TON:0:3","L256 =Q1"] {
        assert!(Cpu::load(ir).is_err());
    }
}

#[test]
fn step_and_stop_in_actual_process() {
    use std::io::Write;
    use std::process::Stdio;
    let path=std::env::temp_dir().join(format!("vsf-{}-timer.ir",std::process::id()));
    std::fs::write(&path,"I0 TON:0:10 B0 =Q0").unwrap();
    let mut child=Command::new(env!("CARGO_BIN_EXE_vsf-plc")).arg(&path)
        .stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
    child.stdin.take().unwrap().write_all(b"IN 1\nSTEP\nSTEP\nSTOP\nSTEP\n").unwrap();
    let out=child.wait_with_output().unwrap();
    std::fs::remove_file(path).unwrap();
    assert!(out.status.success());
    assert_eq!(String::from_utf8(out.stdout).unwrap().lines().collect::<Vec<_>>(),
        vec!["1 1 0 0","2 1 1 0","0 0 0 0","1 0 0 0"]);
}

#[test]
fn station_delay_resets_on_loss_of_clamp() {
    let mut c = compile("examples/TR01-FB.st");
    assert_eq!(c.scan_ms(99,1),1);
    assert_eq!(c.scan_ms(99,199),1);
    assert_eq!(c.scan_ms(97,1),1);
    assert_eq!(c.scan_ms(99,1000),1);
    assert_eq!(c.scan_ms(99,200),3);
    assert_eq!(c.scan(103),5);
    assert_eq!(c.scan(111),9);
    assert_eq!(c.scan(127),0);
    assert_eq!(c.scan(125),16);
    assert_eq!(c.scan(125),16);
    assert_eq!(c.value(1), Some(1));
}

#[test]
fn run_timer_advances_without_new_input() {
    use std::io::{BufRead, BufReader, Write};
    use std::process::{Command, Stdio};
    use std::sync::mpsc::channel;
    use std::time::Duration;

    let path=std::env::temp_dir().join(format!("vsf-{}-run.ir",std::process::id()));
    std::fs::write(&path,"I0 TON:0:30 B0 =Q0").unwrap();
    let mut child=Command::new(env!("CARGO_BIN_EXE_vsf-plc")).arg(&path)
        .stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
    let reader=BufReader::new(child.stdout.take().unwrap());
    let (tx,rx)=channel();
    std::thread::spawn(move || {
        for line in reader.lines().map_while(Result::ok) {
            if tx.send(line).is_err() { break; }
        }
    });
    child.stdin.as_mut().unwrap().write_all(b"IN 1\nRUN\n").unwrap();
    let initial=rx.recv_timeout(Duration::from_secs(3));
    let expired=rx.recv_timeout(Duration::from_secs(3));
    drop(child.stdin.take());
    let result=child.wait().unwrap();
    std::fs::remove_file(path).unwrap();
    assert!(result.success());
    assert_eq!(initial.unwrap().split_whitespace().nth(2),Some("0"));
    assert_eq!(expired.unwrap().split_whitespace().nth(2),Some("1"));
}

#[test]
fn flow_editor_interlocks(){
    let mut cpu=compile("examples/Flow.st");
    for (i,q) in [(4,0),(1,1),(3,3),(7,7),(5,1),(6,0)]{
        assert_eq!(cpu.scan(i<<8),q<<8);
    }
}
