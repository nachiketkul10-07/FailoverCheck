package adapters

import (
	"context"
	"testing"
)

func TestValidateUnitNameRejectsInjection(t *testing.T) {
	valid := []string{"patroni", "patroni@15-main.service", "postgresql_staging.service"}
	for _, u := range valid {
		if err := ValidateUnitName(u); err != nil {
			t.Fatalf("expected valid unit %q, got %v", u, err)
		}
	}

	invalid := []string{"", "patroni; rm -rf /", "pg$(whoami)", "pg && reboot", "../etc/passwd"}
	for _, u := range invalid {
		if err := ValidateUnitName(u); err == nil {
			t.Fatalf("expected invalid unit %q to be rejected", u)
		}
	}
}

func TestRestrictedSystemdAdapterDisabledByDefault(t *testing.T) {
	a := &RestrictedSystemdAdapter{AllowedUnit: "patroni.service", Enabled: false}
	if err := a.StopPrimary(context.Background()); err == nil {
		t.Fatalf("expected disabled adapter to refuse StopPrimary")
	}
}
