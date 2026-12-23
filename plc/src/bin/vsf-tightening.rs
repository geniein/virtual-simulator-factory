#[path = "../equipment.rs"]
mod equipment;
fn main() -> std::io::Result<()> {
    equipment::run("tightening")
}
