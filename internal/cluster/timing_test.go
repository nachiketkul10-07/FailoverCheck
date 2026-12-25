package cluster

import "testing"

func TestValidateTimingConfig(t *testing.T) {
	// Valid: 2 + 2*3 = 8 <= 10 (margin 2)
	ok, errs, margin, _ := ValidateTimingConfig(2, 3, 10)
	if !ok || len(errs) != 0 || margin != 2 {
		t.Fatalf("expected valid config with margin 2, got ok=%v errs=%v margin=%d", ok, errs, margin)
	}

	// Boundary: 2 + 2*4 = 10 <= 10 (margin 0)
	ok, _, margin, _ = ValidateTimingConfig(2, 4, 10)
	if !ok || margin != 0 {
		t.Fatalf("expected boundary config to be valid with margin 0, got ok=%v margin=%d", ok, margin)
	}

	// Invalid: 2 + 2*5 = 12 > 10
	ok, errs, margin, _ = ValidateTimingConfig(2, 5, 10)
	if ok || len(errs) == 0 || margin != -2 {
		t.Fatalf("expected invalid config, got ok=%v errs=%v margin=%d", ok, errs, margin)
	}

	// Invalid minimums
	ok, errs, _, _ = ValidateTimingConfig(0, 0, 3)
	if ok || len(errs) < 3 {
		t.Fatalf("expected minimum validation errors, got errs=%v", errs)
	}
}

func TestParseS6AndPostmasterPID(t *testing.T) {
	pid, err := parseS6ServicePID("up (pid 412) 19 seconds\n")
	if err != nil || pid != 412 {
		t.Fatalf("expected 412, got %d err=%v", pid, err)
	}
	if _, err := parseS6ServicePID("down (exitcode 0) 5 seconds\n"); err == nil {
		t.Fatal("expected error for down service")
	}

	pgPid, err := parsePostmasterPID("519\n/var/lib/postgresql/data-a\n1734789000\n")
	if err != nil || pgPid != 519 {
		t.Fatalf("expected 519, got %d err=%v", pgPid, err)
	}
}

func TestParseHAProxyPrimaryCSV(t *testing.T) {
	csv := "# pxname,svname,qcur,qmax,scur,smax,slim,stot,bin,bout,dreq,dresp,ereq,econ,eresp,wretr,wredis,status\n" +
		"postgres_primary,pg-a,0,0,2,5,25,10,0,0,0,0,0,0,0,0,0,UP,\n" +
		"postgres_primary,pg-b,0,0,0,0,25,0,0,0,0,0,0,0,0,0,0,DOWN,\n"
	stats := parseHAProxyPrimaryCSV(csv)
	if stats["pg-a"].ActiveConns != 2 || stats["pg-a"].Status != "UP" {
		t.Fatalf("unexpected pg-a stats: %+v", stats["pg-a"])
	}
	if stats["pg-b"].ActiveConns != 0 || stats["pg-b"].Status != "DOWN" {
		t.Fatalf("unexpected pg-b stats: %+v", stats["pg-b"])
	}
}
