package community

import (
	"regexp"
	"strings"
	"unicode"
)

// FilterVerdict represents the outcome of content moderation scanning.
type FilterVerdict int

const (
	VerdictClean FilterVerdict = iota
	VerdictGray                // Allowed into shadow-pending review queue
	VerdictBlock               // Hard-blocked immediately
)

// FilterResult contains the moderation decision and matched trigger info.
type FilterResult struct {
	Verdict FilterVerdict
	Reason  string
}

type acNode struct {
	children map[rune]int
	fail     int
	out      []acMatch
}

type acMatch struct {
	word    string
	verdict FilterVerdict
}

// ContentFilter is a lock-free immutable Aho-Corasick multi-pattern matcher + spam/link guard.
type ContentFilter struct {
	nodes []acNode
}

var (
	urlRe     = regexp.MustCompile(`(?i)(https?://|www\.|[a-z0-9\-]+\.(com|cn|net|org|top|xyz|vip|cc|io|me|app)/)`)
	contactRe = regexp.MustCompile(`(?i)(微信|vx|v信|加v|扣扣|qq|企鹅|tg|电报|飞机群)[\s:：\-_]*[a-z0-9_\-]{5,}`)
)

func hasExcessiveRepeat(s string, maxRun int) bool {
	var prev rune
	run := 0
	for _, r := range s {
		if r == prev {
			run++
			if run >= maxRun {
				return true
			}
		} else {
			prev = r
			run = 1
		}
	}
	return false
}

// DefaultBlockWords contains baseline spam, abuse, and compliance-sensitive hard-block terms.
var DefaultBlockWords = []string{
	"代考", "替考", "枪手", "卖答案", "包过", "保过", "刷单", "兼职日结",
	"博彩", "赌博", "时时彩", "色情", "约炮", "裸聊", "发票代开", "办证",
	"法轮功", "六四事件", "反党", "反社会主义", "推翻政权", "分裂国家", "台独", "藏独", "疆独", "港独",
	"nmsl", "cnm", "sb东西", "操你妈", "去死吧", "傻逼",
}

// DefaultGrayWords triggers shadow-pending human review in auto_trust mode.
var DefaultGrayWords = []string{
	"政治敏感", "洗脑", "垃圾教材", "出题人有病", "引流", "加群", "私聊", "公众号", "小红书号", "闲鱼",
}

// NewDefaultFilter builds the default immutable Aho-Corasick filter.
func NewDefaultFilter() *ContentFilter {
	return NewContentFilter(DefaultBlockWords, DefaultGrayWords)
}

// NewContentFilter builds an Aho-Corasick automaton from block and gray word lists.
func NewContentFilter(blockWords, grayWords []string) *ContentFilter {
	f := &ContentFilter{
		nodes: []acNode{{children: make(map[rune]int)}},
	}
	for _, w := range blockWords {
		f.insert(NormalizeForFilter(w), w, VerdictBlock)
	}
	for _, w := range grayWords {
		f.insert(NormalizeForFilter(w), w, VerdictGray)
	}
	f.buildFailures()
	return f
}

func (f *ContentFilter) insert(norm, orig string, verdict FilterVerdict) {
	if norm == "" {
		return
	}
	curr := 0
	for _, r := range norm {
		nxt, ok := f.nodes[curr].children[r]
		if !ok {
			nxt = len(f.nodes)
			f.nodes[curr].children[r] = nxt
			f.nodes = append(f.nodes, acNode{children: make(map[rune]int)})
		}
		curr = nxt
	}
	f.nodes[curr].out = append(f.nodes[curr].out, acMatch{word: orig, verdict: verdict})
}

func (f *ContentFilter) buildFailures() {
	queue := make([]int, 0, len(f.nodes))
	for _, nxt := range f.nodes[0].children {
		f.nodes[nxt].fail = 0
		queue = append(queue, nxt)
	}
	for len(queue) > 0 {
		u := queue[0]
		queue = queue[1:]
		for r, v := range f.nodes[u].children {
			fail := f.nodes[u].fail
			for fail != 0 {
				if _, ok := f.nodes[fail].children[r]; ok {
					break
				}
				fail = f.nodes[fail].fail
			}
			if nxt, ok := f.nodes[fail].children[r]; ok {
				f.nodes[v].fail = nxt
			} else {
				f.nodes[v].fail = 0
			}
			f.nodes[v].out = append(f.nodes[v].out, f.nodes[f.nodes[v].fail].out...)
			queue = append(queue, v)
		}
	}
}

// NormalizeForFilter lowercases, converts fullwidth ASCII to halfwidth, and strips
// whitespace/zero-width/separator punctuation to resist naive obfuscation.
func NormalizeForFilter(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	for _, r := range s {
		// Fullwidth ASCII variants (！ to ～) -> halfwidth
		if r >= 0xFF01 && r <= 0xFF5E {
			r -= 0xFEE0
		}
		// Skip spaces, control chars, zero-width chars, and symbol/punctuation separators
		if unicode.IsSpace(r) || unicode.IsControl(r) || unicode.Is(unicode.Cf, r) || unicode.IsPunct(r) || unicode.IsSymbol(r) {
			continue
		}
		b.WriteRune(unicode.ToLower(r))
	}
	return b.String()
}

// Check runs link/contact/flood checks and Aho-Corasick scanning on raw user text.
func (f *ContentFilter) Check(raw string) FilterResult {
	if urlRe.MatchString(raw) {
		return FilterResult{Verdict: VerdictBlock, Reason: "评论不允许包含外部链接"}
	}
	if contactRe.MatchString(raw) {
		return FilterResult{Verdict: VerdictBlock, Reason: "评论不允许包含联系方式或引流信息"}
	}
	if hasExcessiveRepeat(raw, 10) {
		return FilterResult{Verdict: VerdictBlock, Reason: "评论包含过多无意义重复字符"}
	}

	norm := NormalizeForFilter(raw)
	if norm == "" {
		return FilterResult{Verdict: VerdictBlock, Reason: "评论内容不能为空"}
	}

	curr := 0
	var grayHit string
	for _, r := range norm {
		for curr != 0 {
			if _, ok := f.nodes[curr].children[r]; ok {
				break
			}
			curr = f.nodes[curr].fail
		}
		if nxt, ok := f.nodes[curr].children[r]; ok {
			curr = nxt
		}
		for _, m := range f.nodes[curr].out {
			if m.verdict == VerdictBlock {
				return FilterResult{Verdict: VerdictBlock, Reason: "评论包含违规或敏感词汇，请修改后重试"}
			}
			if m.verdict == VerdictGray && grayHit == "" {
				grayHit = m.word
			}
		}
	}

	if grayHit != "" {
		return FilterResult{Verdict: VerdictGray, Reason: "命中人工复核词"}
	}
	return FilterResult{Verdict: VerdictClean}
}
