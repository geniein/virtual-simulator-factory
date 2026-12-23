PROGRAM Flow
VAR
    Present AT %IX1.0 : BOOL;
    Assembled AT %IX1.1 : BOOL;
    Approved AT %IX1.2 : BOOL;
    TrimReady AT %QX1.0 : BOOL;
    ChassisReady AT %QX1.1 : BOOL;
    FinalReady AT %QX1.2 : BOOL;
END_VAR
TrimReady := Present;
ChassisReady := TrimReady AND Assembled;
FinalReady := ChassisReady AND Approved;
END_PROGRAM
