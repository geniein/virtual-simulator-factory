(* Standalone FB exercise. Q0 becomes true after 30ms; Q1 after two qualified pulses. *)
FUNCTION_BLOCK BatchCheck
VAR_INPUT
    Part : BOOL;
    Clear : BOOL;
END_VAR
VAR_OUTPUT
    Qualified : BOOL;
    Full : BOOL;
END_VAR
VAR
    Stable : TON;
    Count : CTU;
END_VAR
Stable(IN := Part, PT := T#30ms);
Count(CU := Stable.Q, R := Clear, PV := 2);
Qualified := Stable.Q;
Full := Count.Q;
END_FUNCTION_BLOCK

PROGRAM Batch
VAR
    PartIn AT %IX0.0 : BOOL;
    ResetIn AT %IX0.1 : BOOL;
    PartOK AT %QX0.0 : BOOL;
    BatchOK AT %QX0.1 : BOOL;
    CheckA : BatchCheck;
END_VAR
CheckA(Part := PartIn, Clear := ResetIn);
PartOK := CheckA.Qualified;
BatchOK := CheckA.Full;
END_PROGRAM
