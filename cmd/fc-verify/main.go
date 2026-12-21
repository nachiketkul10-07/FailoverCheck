package main

import (
	"encoding/json"
	"fmt"
	"os"

	"failovercheck/internal/models"
	"failovercheck/internal/verify"
)

func main() {
	if len(os.Args) < 2 {
		fmt.Fprintln(os.Stderr, "usage: fc-verify <report.json>")
		os.Exit(2)
	}
	b, err := os.ReadFile(os.Args[1])
	if err != nil {
		fmt.Fprintf(os.Stderr, "read report: %v\n", err)
		os.Exit(1)
	}
	var run models.TestRun
	if err := json.Unmarshal(b, &run); err != nil {
		fmt.Fprintf(os.Stderr, "parse report: %v\n", err)
		os.Exit(1)
	}
	res := verify.CheckKeyedRegisterHistory(run.OperationTraces)
	out, _ := json.MarshalIndent(res, "", "  ")
	fmt.Println(string(out))
	if !res.Valid {
		os.Exit(1)
	}
}
