package telemetry

import (
	"math"
)

// RTBucketIndex maps a duration in ms to its RTBucketUpperMs bin index (0..11).
func RTBucketIndex(durationMs int) int {
	for idx, bound := range RTBucketUpperMs {
		if durationMs <= bound {
			return idx
		}
	}
	return len(RTBucketUpperMs) - 1
}

// EstimateMedianRT interpolates the median response time from the 12-bin histogram.
func EstimateMedianRT(buckets [12]int) float64 {
	total := 0
	for _, c := range buckets {
		total += c
	}
	if total <= 0 {
		return 0
	}
	half := float64(total) / 2.0
	cum := 0
	prevUpper := 0
	for idx, cnt := range buckets {
		upper := RTBucketUpperMs[idx]
		cum += cnt
		if float64(cum) >= half {
			if cnt <= 0 {
				return float64(upper)
			}
			pos := (half - float64(cum-cnt)) / float64(cnt)
			return float64(prevUpper) + pos*float64(upper-prevUpper)
		}
		prevUpper = upper
	}
	return float64(RTBucketUpperMs[len(RTBucketUpperMs)-1])
}

// ComputeOptionEntropy returns Shannon entropy (base 2) of selected single-option keys.
func ComputeOptionEntropy(singleKeys []string) float64 {
	n := len(singleKeys)
	if n == 0 {
		return 0
	}
	counts := make(map[string]int, 4)
	for _, k := range singleKeys {
		counts[k]++
	}
	entropy := 0.0
	fn := float64(n)
	for _, cnt := range counts {
		p := float64(cnt) / fn
		if p > 0 {
			entropy -= p * math.Log2(p)
		}
	}
	return entropy
}

// ComputeEloAbilityWeight applies smooth Gaussian down-weighting for extreme |theta| > 1.5.
func ComputeEloAbilityWeight(theta float64) float64 {
	dist := math.Max(0.0, math.Abs(theta)-1.5)
	if dist <= 0.0 {
		return 1.0
	}
	return math.Max(0.15, math.Exp(-(dist*dist)/(2.0*1.2*1.2)))
}

// DetectSessionAnomaly checks rolling-window straightlining, low-effort, guessing, or rote memorization.
func DetectSessionAnomaly(window []WindowEntry) string {
	winLen := len(window)
	if winLen == 0 {
		return ""
	}
	singleKeys := make([]string, 0, winLen)
	effortSum := 0
	accSum := 0
	rtRatioSum := 0.0
	for _, row := range window {
		if row.SingleKey != "" {
			singleKeys = append(singleKeys, row.SingleKey)
		}
		effortSum += row.NonRapid
		accSum += row.IsCorrect
		rtRatioSum += row.RTRatio
	}

	if len(singleKeys) >= 6 {
		allSame := true
		last := singleKeys[len(singleKeys)-1]
		for i := len(singleKeys) - 6; i < len(singleKeys)-1; i++ {
			if singleKeys[i] != last {
				allSame = false
				break
			}
		}
		if allSame {
			return "straightlining"
		}
	}
	if len(singleKeys) >= 10 && ComputeOptionEntropy(singleKeys) < 0.65 {
		return "straightlining"
	}

	if winLen >= 6 {
		effortRate := float64(effortSum) / float64(winLen)
		if effortRate < 0.65 {
			return "low_effort_session"
		}
	}

	winAcc := float64(accSum) / float64(winLen)
	meanRTRatio := rtRatioSum / float64(winLen)

	if winLen >= 8 && winAcc < 0.15 {
		return "all_wrong_outlier"
	}
	if winLen >= 10 && winAcc <= 0.28 && meanRTRatio < 0.45 {
		return "careless_guesser"
	}
	if winLen >= 12 && winAcc >= 0.96 && meanRTRatio < 0.55 {
		return "rote_memorizer"
	}
	return ""
}

// EvaluationDecision is the deterministic output of 5-stage psychometric evaluation.
type EvaluationDecision struct {
	Accepted       bool
	Reason         string
	IsCorrect      bool
	Weight         float64
	HasWinsorRT    bool
	WinsorizedRTMs int
	NextTheta      float64
	NextEloB       float64
	VoterTheta     float64
}

// VoteDecision is the deterministic output of 5-layer anti-gaming vote evaluation.
type VoteDecision struct {
	Accepted   bool
	Reason     string
	NextVote   string
	NextWeight float64
}

// EvaluateEventInSession runs the exact 5-stage psychometric evaluation from telemetry_engine.py.
func EvaluateEventInSession(
	meta *QuestionMeta,
	selected []string,
	durationMs int,
	attemptNumber int,
	source string,
	tabHidden bool,
	alreadySeen bool,
	qState *QuestionState,
	sess *SessionState,
) EvaluationDecision {
	// Stage 1: Eligibility & payload validation
	if _, ok := allowedSources[source]; !ok || attemptNumber != 1 {
		return EvaluationDecision{Accepted: false, Reason: "non_first_attempt"}
	}
	if len(selected) == 0 {
		return EvaluationDecision{Accepted: false, Reason: "invalid_payload"}
	}
	cleanSel := make([]string, 0, len(selected))
	selectedSet := make(map[string]struct{}, len(selected))
	for _, k := range selected {
		if _, ok := meta.OptionSet[k]; !ok {
			return EvaluationDecision{Accepted: false, Reason: "invalid_payload"}
		}
		cleanSel = append(cleanSel, k)
		selectedSet[k] = struct{}{}
	}
	if (meta.QType == "single" || meta.QType == "judge") && len(cleanSel) != 1 {
		return EvaluationDecision{Accepted: false, Reason: "invalid_payload"}
	}
	if alreadySeen {
		return EvaluationDecision{Accepted: false, Reason: "repeat_exposure"}
	}

	// Ground-truth server-side grading
	isCorrect := len(selectedSet) == len(meta.AnswerSet)
	if isCorrect {
		for k := range selectedSet {
			if _, ok := meta.AnswerSet[k]; !ok {
				isCorrect = false
				break
			}
		}
	}

	// Stage 2: Normative Response Time Effort (RTE / NT15)
	tMin := float64(meta.RTFloorMs)
	if qState.NRaw >= 30 {
		med := EstimateMedianRT(qState.RTBuckets)
		if med > 0 {
			tMin = math.Max(tMin, math.Min(4500.0, 0.15*med))
		}
	}

	clampedRT := durationMs
	if clampedRT < 0 {
		clampedRT = 0
	}
	isRapid := float64(clampedRT) < tMin
	rtRatio := math.Min(2.0, float64(clampedRT)/math.Max(1.0, meta.ExpectedNormalRTMs))

	// Update rolling session window (max 20) before checking session-level anomalies
	singleKey := ""
	if meta.QType == "single" || meta.QType == "judge" {
		singleKey = cleanSel[0]
	}
	correctInt := 0
	if isCorrect {
		correctInt = 1
	}
	nonRapidInt := 1
	if isRapid {
		nonRapidInt = 0
	}
	sess.Window = append(sess.Window, WindowEntry{
		SingleKey: singleKey,
		IsCorrect: correctInt,
		RTRatio:   roundTo(rtRatio, 3),
		NonRapid:  nonRapidInt,
	})
	if len(sess.Window) > 20 {
		sess.Window = append([]WindowEntry(nil), sess.Window[len(sess.Window)-20:]...)
	}

	if isRapid {
		reason := "rapid_guess"
		if isCorrect {
			reason = "rapid_memorize"
		}
		return EvaluationDecision{
			Accepted:  false,
			Reason:    reason,
			IsCorrect: isCorrect,
		}
	}

	// Stage 3: Session behavioral anomalies
	if anomaly := DetectSessionAnomaly(sess.Window); anomaly != "" {
		return EvaluationDecision{
			Accepted:  false,
			Reason:    anomaly,
			IsCorrect: isCorrect,
		}
	}

	// Stage 4: Online Elo-IRT ability weighting & update
	theta := sess.Theta
	eloB := qState.EloB
	weight := ComputeEloAbilityWeight(theta)
	prob := 1.0 / (1.0 + math.Exp(-(theta - eloB)))
	outcome := 0.0
	if isCorrect {
		outcome = 1.0
	}
	nextTheta := clampFloat(theta+0.25*(outcome-prob), -3.5, 3.5)
	nextEloB := clampFloat(eloB+0.12*(prob-outcome)*weight, -3.5, 3.5)
	sess.Theta = roundTo(nextTheta, 4)

	hasWinsorRT := false
	winsorRT := 0
	if !tabHidden && float64(clampedRT) >= tMin && clampedRT <= 180000 {
		hasWinsorRT = true
		winsorRT = clampedRT
	}

	return EvaluationDecision{
		Accepted:       true,
		Reason:         "accepted",
		IsCorrect:      isCorrect,
		Weight:         weight,
		HasWinsorRT:    hasWinsorRT,
		WinsorizedRTMs: winsorRT,
		NextTheta:      nextTheta,
		NextEloB:       nextEloB,
		VoterTheta:     theta,
	}
}

// ApplyAcceptedToQuestion updates question counters in-place (caller holds shard write lock).
func ApplyAcceptedToQuestion(meta *QuestionMeta, selected []string, dec EvaluationDecision, qState *QuestionState) {
	w := dec.Weight
	vt := dec.VoterTheta
	qState.NRaw++
	qState.NEff += w
	if dec.IsCorrect {
		qState.CorrectEff += w
		qState.ThetaCSum += vt * w
		qState.ThetaCN += w
	} else {
		qState.ThetaWSum += vt * w
		qState.ThetaWN += w
	}
	qState.EloB = roundTo(dec.NextEloB, 4)

	if dec.HasWinsorRT {
		qState.RTSumMs += float64(dec.WinsorizedRTMs)
		qState.RTCount++
		qState.RTBuckets[RTBucketIndex(dec.WinsorizedRTMs)]++
	}

	seenOpt := make(map[string]struct{}, len(selected))
	for _, k := range selected {
		if _, dup := seenOpt[k]; dup {
			continue
		}
		seenOpt[k] = struct{}{}
		qState.OptCounts[k] += w
		if _, isAns := meta.AnswerSet[k]; !isAns {
			qState.WrongCounts[k] += w
		}
	}
	if meta.QType == "multiple" {
		for k := range meta.AnswerSet {
			if _, picked := seenOpt[k]; !picked {
				qState.MissedCounts[k] += w
			}
		}
	}
	qState.dirty = true
}

// EvaluateVoteInSession runs the exact 5-layer anti-gaming vote debiasing from telemetry_engine.py.
func EvaluateVoteInSession(
	meta *QuestionMeta,
	vote string,
	alreadySeen bool,
	hasOutcome bool,
	answeredCorrect bool,
	hasDuration bool,
	durationMs int,
	prevVote string,
	sess *SessionState,
) VoteDecision {
	if _, ok := allowedVotes[vote]; !ok {
		return VoteDecision{Accepted: false, Reason: "vote_invalid_payload"}
	}
	cleanPrev := "none"
	if _, ok := allowedVotes[prevVote]; ok {
		cleanPrev = prevVote
	}
	if vote == cleanPrev {
		return VoteDecision{Accepted: false, Reason: "vote_no_change"}
	}
	if vote == "none" {
		return VoteDecision{Accepted: true, Reason: "accepted", NextVote: "none", NextWeight: 0}
	}

	// Layer 1: Answer-gated proof
	if !alreadySeen && (!hasDuration || durationMs < meta.RTFloorMs) {
		return VoteDecision{Accepted: false, Reason: "vote_unseen"}
	}

	// Layer 2: Session credibility
	if DetectSessionAnomaly(sess.Window) != "" {
		return VoteDecision{Accepted: false, Reason: "vote_low_trust"}
	}

	// Layer 3: Online IRT ability trust & exposure verification
	theta := sess.Theta
	sigmoidTheta := 1.0 / (1.0 + math.Exp(-theta))
	w := 0.70 + 0.30*sigmoidTheta
	if theta >= 0.6 && len(sess.Window) >= 5 {
		w += 0.10
	}
	if !alreadySeen {
		w *= 0.65
	}

	// Layer 4: Outcome-conditioned rage-trashing debiasing
	switch vote {
	case "trash":
		if hasOutcome {
			if answeredCorrect {
				w *= 1.15
			} else {
				if theta >= 0.5 && hasDuration && float64(durationMs) >= meta.ExpectedNormalRTMs {
					w *= 0.75
				} else {
					w *= 0.35
				}
			}
		}
	case "gem":
		if hasOutcome {
			if !answeredCorrect {
				w *= 1.15
			} else {
				w *= 0.95
			}
		}
	}

	// Layer 5: Polarity-spammer entropy attenuation
	var voteChar byte = 't'
	if vote == "gem" {
		voteChar = 'g'
	}
	if len(sess.VoteHist) >= 6 {
		sameCount := 0
		for _, c := range sess.VoteHist {
			if c == voteChar {
				sameCount++
			}
		}
		sameRatio := float64(sameCount) / float64(len(sess.VoteHist))
		if len(sess.VoteHist) >= 12 && sameRatio >= 0.92 {
			return VoteDecision{Accepted: false, Reason: "vote_low_trust"}
		}
		if sameRatio >= 0.85 {
			w *= math.Max(0.10, 1.0-(sameRatio-0.75)*3.5)
		}
	}

	sess.VoteHist = append(sess.VoteHist, voteChar)
	if len(sess.VoteHist) > 20 {
		sess.VoteHist = append([]byte(nil), sess.VoteHist[len(sess.VoteHist)-20:]...)
	}

	w = roundTo(clampFloat(w, 0.10, 1.25), 4)
	return VoteDecision{
		Accepted:   true,
		Reason:     "accepted",
		NextVote:   vote,
		NextWeight: w,
	}
}

// ApplyVoteToQuestion applies an O(1) idempotent vote transition onto qState.
func ApplyVoteToQuestion(qState *QuestionState, prevVote string, prevWeight float64, nextVote string, nextWeight float64) {
	pw := math.Max(0.0, prevWeight)
	switch prevVote {
	case "gem":
		qState.GemRaw = max(0, qState.GemRaw-1)
		qState.GemEff = math.Max(0.0, roundTo(qState.GemEff-pw, 4))
	case "trash":
		qState.TrashRaw = max(0, qState.TrashRaw-1)
		qState.TrashEff = math.Max(0.0, roundTo(qState.TrashEff-pw, 4))
	}

	nw := math.Max(0.0, nextWeight)
	switch nextVote {
	case "gem":
		qState.GemRaw++
		qState.GemEff = roundTo(qState.GemEff+nw, 4)
	case "trash":
		qState.TrashRaw++
		qState.TrashEff = roundTo(qState.TrashEff+nw, 4)
	}
	qState.dirty = true
}

// ComputeQuestionValue computes the 0..100 value score, tier ("gem"|"normal"|"low"), and optional reason.
func ComputeQuestionValue(qState *QuestionState, smoothedAcc float64, topTrap *TopTrap) (int, string, string) {
	nEff := math.Max(1.0, qState.NEff)
	discDelta := 0.0
	if qState.ThetaCN > 0 && qState.ThetaWN > 0 {
		dRaw := (qState.ThetaCSum / qState.ThetaCN) - (qState.ThetaWSum / qState.ThetaWN)
		nDisc := math.Min(qState.ThetaCN, qState.ThetaWN) * 2.0
		dShrunk := (dRaw*nDisc + 0.30*6.0) / (nDisc + 6.0)
		discDelta = clampFloat((dShrunk-0.30)*28.0, -26.0, 18.0)
	}

	p := clampFloat(smoothedAcc, 0.0, 1.0)
	var diffScore float64
	switch {
	case p >= 0.35 && p <= 0.76:
		diffScore = 72.0
	case p > 0.76:
		diffScore = math.Max(26.0, 72.0-((p-0.76)/0.22)*46.0)
	default:
		if discDelta < -6.0 {
			diffScore = 42.0
		} else {
			diffScore = 66.0
		}
	}

	trapBonus := 0.0
	if topTrap != nil && topTrap.Pct >= 18 && discDelta >= -4.0 {
		trapBonus = 5.0
	}

	gemEff := qState.GemEff
	trashEff := qState.TrashEff

	netTrash := math.Max(0.0, trashEff-gemEff*1.2)
	trashRate := netTrash / (nEff + 8.0)
	trashPenalty := math.Min(42.0, trashRate*150.0)

	gemBoost := math.Min(26.0, (gemEff/(nEff+6.0))*85.0+math.Min(10.0, gemEff*2.2))

	score := diffScore + discDelta + trapBonus + gemBoost - trashPenalty

	if netTrash >= 3.5 && trashRate >= 0.22 && discDelta < 6.0 {
		score = math.Min(score, 36.0)
	}
	if gemEff >= 3.0 && gemEff > trashEff*1.5 && discDelta >= -6.0 {
		score = math.Max(score, 78.0)
	}

	valueScore := clampInt(int(math.Round(score)), 0, 100)
	switch {
	case valueScore >= 76:
		reason := "high_disc"
		if gemEff >= 2.5 && gemEff > trashEff*1.5 {
			reason = "consensus_gem"
		}
		return valueScore, "gem", reason
	case valueScore <= 38:
		reason := "trivial"
		if netTrash >= 2.5 && trashRate >= 0.16 {
			reason = "consensus_trash"
		} else if discDelta <= -8.0 {
			reason = "negative_disc"
		}
		return valueScore, "low", reason
	default:
		return valueScore, "normal", ""
	}
}

// BuildPublicQuestionStat computes the public JSON DTO for one question, or nil if below minSamples.
func BuildPublicQuestionStat(meta *QuestionMeta, qState *QuestionState, minSamples, valueMinAnswers, valueMinVotes int) *QuestionStat {
	if qState.NRaw < minSamples || qState.NEff <= 0 {
		return nil
	}
	prior, ok := betaPriors[meta.QType]
	if !ok {
		prior = betaPrior{p: 0.70, m: 4.0}
	}
	smoothed := (qState.CorrectEff + prior.m*prior.p) / (qState.NEff + prior.m)
	accuracy := clampInt(int(math.Round(smoothed*100.0)), 0, 100)

	avgSec := 0.0
	if qState.RTCount > 0 {
		avgSec = roundTo((qState.RTSumMs/float64(qState.RTCount))/1000.0, 1)
	}

	optionDist := make(map[string]int, len(meta.OptionKeys))
	for _, k := range meta.OptionKeys {
		pct := (qState.OptCounts[k] / qState.NEff) * 100.0
		optionDist[k] = clampInt(int(math.Round(pct)), 0, 100)
	}

	var topTrap *TopTrap
	bestScore := 0.0
	if meta.QType == "multiple" {
		for _, k := range meta.OptionKeys {
			if _, isAns := meta.AnswerSet[k]; isAns {
				pct := (qState.MissedCounts[k] / qState.NEff) * 100.0
				if pct >= 10.0 && pct > bestScore {
					bestScore = pct
					topTrap = &TopTrap{Key: k, Kind: "missed", Pct: min(100, int(math.Round(pct)))}
				}
			} else {
				pct := (qState.WrongCounts[k] / qState.NEff) * 100.0
				if pct >= 10.0 && pct > bestScore {
					bestScore = pct
					topTrap = &TopTrap{Key: k, Kind: "wrong", Pct: min(100, int(math.Round(pct)))}
				}
			}
		}
	} else {
		for _, k := range meta.OptionKeys {
			if _, isAns := meta.AnswerSet[k]; !isAns {
				pct := (qState.WrongCounts[k] / qState.NEff) * 100.0
				if pct >= 10.0 && pct > bestScore {
					bestScore = pct
					topTrap = &TopTrap{Key: k, Kind: "wrong", Pct: min(100, int(math.Round(pct)))}
				}
			}
		}
	}

	nPub := int(math.Round(qState.NEff))
	if nPub < 1 {
		nPub = 1
	}
	res := &QuestionStat{
		N:          nPub,
		Accuracy:   accuracy,
		AvgSec:     avgSec,
		OptionDist: optionDist,
		TopTrap:    topTrap,
	}

	voteRaw := qState.GemRaw + qState.TrashRaw
	if voteRaw >= 3 {
		gc := qState.GemRaw
		tc := qState.TrashRaw
		res.GemCount = &gc
		res.TrashCount = &tc
	}

	valueReady := (qState.NRaw >= valueMinAnswers) || (voteRaw >= valueMinVotes && qState.NRaw >= minSamples)
	if valueReady {
		vScore, vTier, vReason := ComputeQuestionValue(qState, smoothed, topTrap)
		res.ValueScore = &vScore
		res.ValueTier = vTier
		res.ValueReason = vReason
	}
	return res
}

func roundTo(val float64, decimals int) float64 {
	pow := math.Pow(10, float64(decimals))
	return math.Round(val*pow) / pow
}

func clampFloat(v, lo, hi float64) float64 {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

func clampInt(v, lo, hi int) int {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}
