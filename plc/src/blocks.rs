//! One state record per declared block. All times are milliseconds.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Kind { Ton, Tof, Tp, Ctu, Ctd, Rising, Falling }

impl Kind {
    pub fn parse(name: &str) -> Option<Self> {
        match name {
            "TON" => Some(Self::Ton), "TOF" => Some(Self::Tof), "TP" => Some(Self::Tp),
            "CTU" => Some(Self::Ctu), "CTD" => Some(Self::Ctd),
            "R_TRIG" => Some(Self::Rising), "F_TRIG" => Some(Self::Falling),
            _ => None,
        }
    }
    pub fn arity(self) -> usize {
        if matches!(self, Self::Ctu | Self::Ctd) { 2 } else { 1 }
    }
}

#[derive(Clone, Copy, Debug, Default)]
pub struct Block {
    pub q: bool,
    pub value: u32, // ET for a timer, CV for a counter
    previous: bool,
    timing: bool,
}

impl Block {
    pub fn update(&mut self, kind: Kind, x: bool, control: bool, preset: u32, dt: u32) {
        let rise = x && !self.previous;
        let fall = !x && self.previous;
        self.previous = x;
        match kind {
            Kind::Ton => {
                self.value = if !x || rise { 0 } else { self.value.saturating_add(dt).min(preset) };
                self.q = x && self.value >= preset;
            }
            Kind::Tof => {
                if x {
                    self.value = 0;
                    self.q = true;
                } else if self.q {
                    if !fall { self.value = self.value.saturating_add(dt).min(preset); }
                    self.q = self.value < preset;
                }
            }
            Kind::Tp => {
                if rise && !self.timing {
                    self.value = 0;
                    self.timing = true;
                } else if self.timing {
                    self.value = self.value.saturating_add(dt).min(preset);
                }
                self.timing = self.timing && self.value < preset;
                self.q = self.timing;
                if !self.timing && !x { self.value = 0; }
            }
            Kind::Ctu => {
                if control { self.value = 0; }
                else if rise && self.value < preset { self.value += 1; }
                self.q = self.value >= preset;
            }
            Kind::Ctd => {
                if control { self.value = preset; }
                else if rise { self.value = self.value.saturating_sub(1); }
                self.q = self.value == 0;
            }
            Kind::Rising => self.q = rise,
            Kind::Falling => self.q = fall,
        }
    }
}
