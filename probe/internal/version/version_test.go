package version

import (
	"strings"
	"testing"
)

func TestUserAgent(t *testing.T) {
	ua := UserAgent()
	if !strings.HasPrefix(ua, "tidepool-probe/") || strings.TrimPrefix(ua, "tidepool-probe/") == "" {
		t.Fatalf("UserAgent() = %q", ua)
	}
	if ua != "tidepool-probe/"+Version {
		t.Fatalf("UserAgent() = %q, want version %q", ua, Version)
	}
}
