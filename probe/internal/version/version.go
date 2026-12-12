// Package version holds the probe's version and the User-Agent it sends.
package version

// Version is the probe's release version; bump it by hand with each release.
const Version = "0.1.0"

// UserAgent is the User-Agent header sent on checks and reports.
func UserAgent() string { return "tidepool-probe/" + Version }
