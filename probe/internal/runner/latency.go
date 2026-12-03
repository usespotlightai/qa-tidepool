package runner

import (
	"math"
	"sort"
	"time"
)

// latencyWindow is how far back latencies count towards p95_ms.
const latencyWindow = time.Hour

type sample struct {
	at time.Time
	ms int
}

// latencies keeps the recent latency samples per probe. It is not safe for
// concurrent use: the runner touches it only from its single run loop.
type latencies struct {
	byProbe map[string][]sample
}

// add records a sample and drops that probe's samples that are no longer in
// the window, so memory stays bounded by age.
func (l *latencies) add(name string, at time.Time, ms int) {
	if l.byProbe == nil {
		l.byProbe = map[string][]sample{}
	}
	l.byProbe[name] = append(prune(l.byProbe[name], at), sample{at, ms})
}

// p95 is the nearest-rank 95th percentile of the samples in the window ending
// at now; ok is false when there are none.
func (l *latencies) p95(name string, now time.Time) (int, bool) {
	ss := prune(l.byProbe[name], now)
	l.byProbe[name] = ss
	if len(ss) == 0 {
		return 0, false
	}
	ms := make([]int, len(ss))
	for i, s := range ss {
		ms[i] = s.ms
	}
	sort.Ints(ms)
	return ms[int(math.Ceil(0.95*float64(len(ms))))-1], true
}

func (l *latencies) forget(name string) { delete(l.byProbe, name) }

func (l *latencies) total() int {
	n := 0
	for _, ss := range l.byProbe {
		n += len(ss)
	}
	return n
}

// prune drops samples at or before now-window; samples are in time order.
func prune(ss []sample, now time.Time) []sample {
	cut := now.Add(-latencyWindow)
	i := 0
	for i < len(ss) && !ss[i].at.After(cut) {
		i++
	}
	return append(ss[:0:0], ss[i:]...)
}
