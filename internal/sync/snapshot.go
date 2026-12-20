package sync

import (
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"sync"

	"github.com/klauspost/compress/zstd"
)

var (
	snapMagicV1        = [4]byte{'S', 'Z', 'B', 1}
	errCorruptSnapshot = errors.New("corrupt zstd snapshot payload")
)

const (
	flagInWrongBook     byte = 1 << 0
	flagBookmarked      byte = 1 << 1
	flagHasNextReview   byte = 1 << 2
	flagHasLastCorrect  byte = 1 << 3
	flagHasLastWrong    byte = 1 << 4
	flagHasLastDuration byte = 1 << 5
	flagResultShift          = 6
)

// Legacy JSON fallback structs (for backward compatibility if any JSON-encoded blob exists).
type compactRecord struct {
	A  int      `json:"a,omitempty"`
	C  int      `json:"c,omitempty"`
	W  int      `json:"w,omitempty"`
	CC int      `json:"cc,omitempty"`
	WB bool     `json:"wb,omitempty"`
	BM bool     `json:"bm,omitempty"`
	ES int      `json:"es,omitempty"`
	NR *int64   `json:"nr,omitempty"`
	LA int64    `json:"la,omitempty"`
	LC *int64   `json:"lc,omitempty"`
	LW *int64   `json:"lw,omitempty"`
	BU int64    `json:"bu,omitempty"`
	LR string   `json:"lr,omitempty"`
	LD *float64 `json:"ld,omitempty"`
	SQ int64    `json:"sq,omitempty"`
}

type courseSnapshotBlob struct {
	V int                      `json:"v"`
	R map[string]compactRecord `json:"r"`
}

var (
	zstdEncPool = sync.Pool{
		New: func() any {
			enc, err := zstd.NewWriter(nil,
				zstd.WithEncoderLevel(zstd.SpeedFastest),
				zstd.WithEncoderConcurrency(1),
			)
			if err != nil {
				panic(fmt.Sprintf("sync: init zstd encoder: %v", err))
			}
			return enc
		},
	}
	zstdDecPool = sync.Pool{
		New: func() any {
			dec, err := zstd.NewReader(nil,
				zstd.WithDecoderConcurrency(1),
				zstd.WithDecoderMaxMemory(16<<20),
			)
			if err != nil {
				panic(fmt.Sprintf("sync: init zstd decoder: %v", err))
			}
			return dec
		},
	}
)

// EncodeCourseSnapshot serializes a course's record map using a zero-reflection compact binary
// codec and compresses it with Zstd.
func EncodeCourseSnapshot(records map[string]DeltaRecord) ([]byte, error) {
	// Estimate ~44 bytes per record pre-compression.
	buf := make([]byte, 0, 16+len(records)*48)
	buf = append(buf, snapMagicV1[:]...)
	buf = binary.AppendUvarint(buf, uint64(len(records)))

	for qid, r := range records {
		buf = binary.AppendUvarint(buf, uint64(len(qid)))
		buf = append(buf, qid...)

		var flags byte
		if r.InWrongBook {
			flags |= flagInWrongBook
		}
		if r.Bookmarked {
			flags |= flagBookmarked
		}
		if r.NextReviewAt != nil {
			flags |= flagHasNextReview
		}
		if r.LastCorrectAt != nil {
			flags |= flagHasLastCorrect
		}
		if r.LastWrongAt != nil {
			flags |= flagHasLastWrong
		}
		if r.LastDurationSec != nil {
			flags |= flagHasLastDuration
		}
		switch r.LastResult {
		case "correct":
			flags |= 1 << flagResultShift
		case "wrong":
			flags |= 2 << flagResultShift
		}
		buf = append(buf, flags)

		buf = binary.AppendUvarint(buf, uint64(maxInt(0, r.Attempts)))
		buf = binary.AppendUvarint(buf, uint64(maxInt(0, r.CorrectCount)))
		buf = binary.AppendUvarint(buf, uint64(maxInt(0, r.WrongCount)))
		buf = binary.AppendUvarint(buf, uint64(maxInt(0, r.ConsecutiveCorrect)))
		buf = binary.AppendUvarint(buf, uint64(maxInt(0, r.EbbinghausStage)))
		buf = binary.AppendUvarint(buf, uint64(maxInt64(0, r.LastAttemptAt)))
		buf = binary.AppendUvarint(buf, uint64(maxInt64(0, r.BookmarkUpdatedAt)))
		buf = binary.AppendUvarint(buf, uint64(maxInt64(0, r.SyncSeq)))

		if r.NextReviewAt != nil {
			buf = binary.AppendUvarint(buf, uint64(maxInt64(0, *r.NextReviewAt)))
		}
		if r.LastCorrectAt != nil {
			buf = binary.AppendUvarint(buf, uint64(maxInt64(0, *r.LastCorrectAt)))
		}
		if r.LastWrongAt != nil {
			buf = binary.AppendUvarint(buf, uint64(maxInt64(0, *r.LastWrongAt)))
		}
		if r.LastDurationSec != nil {
			buf = binary.LittleEndian.AppendUint64(buf, math.Float64bits(*r.LastDurationSec))
		}
	}

	enc := zstdEncPool.Get().(*zstd.Encoder)
	defer zstdEncPool.Put(enc)
	return enc.EncodeAll(buf, make([]byte, 0, len(buf)/3+64)), nil
}

// DecodeCourseSnapshot decompresses a Zstd snapshot blob into a map of DeltaRecords keyed by questionID.
func DecodeCourseSnapshot(courseID string, blob []byte) (map[string]DeltaRecord, error) {
	if len(blob) == 0 {
		return make(map[string]DeltaRecord), nil
	}
	dec := zstdDecPool.Get().(*zstd.Decoder)
	defer zstdDecPool.Put(dec)
	raw, err := dec.DecodeAll(blob, nil)
	if err != nil {
		return nil, err
	}
	if len(raw) == 0 {
		return make(map[string]DeltaRecord), nil
	}
	// Transparent fallback for JSON-encoded blobs if ever encountered.
	if raw[0] == '{' {
		return decodeJSONSnapshotFallback(courseID, raw)
	}
	if len(raw) < 4 || raw[0] != snapMagicV1[0] || raw[1] != snapMagicV1[1] || raw[2] != snapMagicV1[2] || raw[3] != snapMagicV1[3] {
		return nil, errCorruptSnapshot
	}

	pos := 4
	count, n := binary.Uvarint(raw[pos:])
	if n <= 0 || count > 200000 {
		return nil, errCorruptSnapshot
	}
	pos += n

	out := make(map[string]DeltaRecord, count)
	readUV := func() (uint64, bool) {
		v, m := binary.Uvarint(raw[pos:])
		if m <= 0 {
			return 0, false
		}
		pos += m
		return v, true
	}

	for i := uint64(0); i < count; i++ {
		qLen, ok := readUV()
		if !ok || qLen > uint64(len(raw)-pos) {
			return nil, errCorruptSnapshot
		}
		qid := string(raw[pos : pos+int(qLen)])
		pos += int(qLen)

		if pos >= len(raw) {
			return nil, errCorruptSnapshot
		}
		flags := raw[pos]
		pos++

		att, ok1 := readUV()
		cor, ok2 := readUV()
		wrg, ok3 := readUV()
		con, ok4 := readUV()
		eb, ok5 := readUV()
		la, ok6 := readUV()
		bu, ok7 := readUV()
		sq, ok8 := readUV()
		if !(ok1 && ok2 && ok3 && ok4 && ok5 && ok6 && ok7 && ok8) {
			return nil, errCorruptSnapshot
		}

		r := DeltaRecord{
			CourseID:           courseID,
			QuestionID:         qid,
			Attempts:           int(att),
			CorrectCount:       int(cor),
			WrongCount:         int(wrg),
			ConsecutiveCorrect: int(con),
			InWrongBook:        flags&flagInWrongBook != 0,
			Bookmarked:         flags&flagBookmarked != 0,
			EbbinghausStage:    int(eb),
			LastAttemptAt:      int64(la),
			BookmarkUpdatedAt:  int64(bu),
			SyncSeq:            int64(sq),
		}
		switch (flags >> flagResultShift) & 0x3 {
		case 1:
			r.LastResult = "correct"
		case 2:
			r.LastResult = "wrong"
		}
		if flags&flagHasNextReview != 0 {
			v, ok := readUV()
			if !ok {
				return nil, errCorruptSnapshot
			}
			iv := int64(v)
			r.NextReviewAt = &iv
		}
		if flags&flagHasLastCorrect != 0 {
			v, ok := readUV()
			if !ok {
				return nil, errCorruptSnapshot
			}
			iv := int64(v)
			r.LastCorrectAt = &iv
		}
		if flags&flagHasLastWrong != 0 {
			v, ok := readUV()
			if !ok {
				return nil, errCorruptSnapshot
			}
			iv := int64(v)
			r.LastWrongAt = &iv
		}
		if flags&flagHasLastDuration != 0 {
			if pos+8 > len(raw) {
				return nil, errCorruptSnapshot
			}
			fv := math.Float64frombits(binary.LittleEndian.Uint64(raw[pos : pos+8]))
			pos += 8
			r.LastDurationSec = &fv
		}
		out[qid] = r
	}
	return out, nil
}

func decodeJSONSnapshotFallback(courseID string, raw []byte) (map[string]DeltaRecord, error) {
	var parsed courseSnapshotBlob
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return nil, err
	}
	out := make(map[string]DeltaRecord, len(parsed.R))
	for qid, c := range parsed.R {
		lr := c.LR
		if lr == "c" {
			lr = "correct"
		} else if lr == "w" {
			lr = "wrong"
		}
		out[qid] = DeltaRecord{
			CourseID:           courseID,
			QuestionID:         qid,
			Attempts:           c.A,
			CorrectCount:       c.C,
			WrongCount:         c.W,
			ConsecutiveCorrect: c.CC,
			InWrongBook:        c.WB,
			Bookmarked:         c.BM,
			EbbinghausStage:    c.ES,
			NextReviewAt:       c.NR,
			LastAttemptAt:      c.LA,
			LastCorrectAt:      c.LC,
			LastWrongAt:        c.LW,
			BookmarkUpdatedAt:  c.BU,
			LastResult:         lr,
			LastDurationSec:    c.LD,
			SyncSeq:            c.SQ,
		}
	}
	return out, nil
}

func maxInt64(a, b int64) int64 {
	if a > b {
		return a
	}
	return b
}
