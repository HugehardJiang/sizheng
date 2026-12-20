package community

import "testing"

func TestContentFilter(t *testing.T) {
	f := NewDefaultFilter()

	cases := []struct {
		name string
		text string
		want FilterVerdict
	}{
		{"clean mnemonic", "口诀：一化三改，先手工业农业再资本主义工商业。", VerdictClean},
		{"block direct", "这里提供期末代考服务", VerdictBlock},
		{"block obfuscated", "期 末 代·考 包-过", VerdictBlock},
		{"block fullwidth", "ａｂｃ ＮＭＳＬ", VerdictBlock},
		{"block url", "看解析去 https://example.com/spam", VerdictBlock},
		{"block contact", "加我微信: abc123456 拿押题", VerdictBlock},
		{"block flood", "啊啊啊啊啊啊啊啊啊啊啊啊", VerdictBlock},
		{"gray word", "这道题私聊讨论一下", VerdictGray},
	}

	for _, tc := range cases {
		res := f.Check(tc.text)
		if res.Verdict != tc.want {
			t.Errorf("%s: Check(%q) = %v (%s), want %v", tc.name, tc.text, res.Verdict, res.Reason, tc.want)
		}
	}
}

func BenchmarkContentFilter(b *testing.B) {
	f := NewDefaultFilter()
	sample := "记忆口诀：实践是检验真理的唯一标准，注意区分绝对真理与相对真理的辩证统一关系，考试常把绝对真理偷换为终极真理。"
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if res := f.Check(sample); res.Verdict != VerdictClean {
			b.Fatalf("unexpected verdict %v", res.Verdict)
		}
	}
}
