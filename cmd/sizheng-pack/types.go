package main

// OptionItem mirrors the frontend OptionItem interface.
type OptionItem struct {
	Key  string `json:"key"`
	Text string `json:"text"`
}

// Question mirrors the unified frontend Question interface.
type Question struct {
	ID              string       `json:"id"`
	BankID          string       `json:"bankId"`
	BankName        string       `json:"bankName"`
	ChapterID       string       `json:"chapterId"`
	ChapterTitle    string       `json:"chapterTitle"`
	SectionID       string       `json:"sectionId"`
	SectionTitle    string       `json:"sectionTitle"`
	Type            string       `json:"type"`
	Number          int          `json:"number"`
	Stem            string       `json:"stem"`
	Options         []OptionItem `json:"options"`
	Answer          []string     `json:"answer"`
	AnswerStr       string       `json:"answerStr"`
	SubTopic        string       `json:"subTopic,omitempty"`
	Explanation     string       `json:"explanation,omitempty"`
	AnswerNote      string       `json:"answerNote,omitempty"`
	NotePointIDs    []string     `json:"notePointIds,omitempty"`
	MergedBankNames []string     `json:"mergedBankNames,omitempty"`
}

// BankMeta describes a sub-bank within a course.
type BankMeta struct {
	ID            string `json:"id"`
	Name          string `json:"name"`
	SourceFile    string `json:"sourceFile"`
	Description   string `json:"description"`
	JudgeCount    int    `json:"judgeCount"`
	SingleCount   int    `json:"singleCount"`
	MultipleCount int    `json:"multipleCount"`
	TotalCount    int    `json:"totalCount"`
	IsCurated     bool   `json:"isCurated,omitempty"`
	VirtualOnly   bool   `json:"virtualOnly,omitempty"`
}

// SectionMeta describes a textbook section within a chapter.
type SectionMeta struct {
	ID            string `json:"id"`
	ChapterID     string `json:"chapterId"`
	Index         int    `json:"index"`
	Title         string `json:"title"`
	JudgeCount    int    `json:"judgeCount"`
	SingleCount   int    `json:"singleCount"`
	MultipleCount int    `json:"multipleCount"`
	TotalCount    int    `json:"totalCount"`
}

// ChapterMeta describes a textbook chapter and its sections.
type ChapterMeta struct {
	ID       string        `json:"id"`
	Index    int           `json:"index"`
	Title    string        `json:"title"`
	Subtitle string        `json:"subtitle"`
	Sections []SectionMeta `json:"sections"`
}

// QuestionBankMeta summarizes counts for a course question bank.
type QuestionBankMeta struct {
	Title          string `json:"title"`
	TotalBanks     int    `json:"totalBanks"`
	TotalChapters  int    `json:"totalChapters"`
	TotalSections  int    `json:"totalSections"`
	TotalQuestions int    `json:"totalQuestions"`
	JudgeCount     int    `json:"judgeCount"`
	SingleCount    int    `json:"singleCount"`
	MultipleCount  int    `json:"multipleCount"`
	GeneratedAt    string `json:"generatedAt"`
}

// RawQuestionBank matches source questions.json files from mayuan and xigai.
type RawQuestionBank struct {
	Meta      QuestionBankMeta `json:"meta"`
	Banks     []BankMeta       `json:"banks"`
	Chapters  []ChapterMeta    `json:"chapters"`
	Questions []Question       `json:"questions"`
}

// RawCuratedBank matches mayuan/src/data/curated_bank.json.
type RawCuratedBank struct {
	Meta struct {
		ID               string `json:"id"`
		Name             string `json:"name"`
		Description      string `json:"description"`
		TotalCount       int    `json:"totalCount"`
		SelectedCount    int    `json:"selectedCount"`
		SynthesizedCount int    `json:"synthesizedCount"`
		JudgeCount       int    `json:"judgeCount"`
		SingleCount      int    `json:"singleCount"`
		MultipleCount    int    `json:"multipleCount"`
	} `json:"meta"`
	SelectedIDs          []string   `json:"selectedIds"`
	SynthesizedQuestions []Question `json:"synthesizedQuestions"`
}

// NotePoint mirrors frontend NotePoint.
type NotePoint struct {
	ID      string   `json:"id"`
	Heading string   `json:"heading"`
	Content string   `json:"content"`
	Tags    []string `json:"tags,omitempty"`
}

// SectionNote mirrors frontend SectionNote.
type SectionNote struct {
	SectionID string      `json:"sectionId"`
	Title     string      `json:"title"`
	Overview  string      `json:"overview"`
	Points    []NotePoint `json:"points"`
	Mnemonics []string    `json:"mnemonics,omitempty"`
}

// KnowledgeNotesMeta holds optional note file metadata.
type KnowledgeNotesMeta struct {
	Title       string `json:"title,omitempty"`
	Version     string `json:"version,omitempty"`
	ClozeSyntax string `json:"clozeSyntax,omitempty"`
	Description string `json:"description,omitempty"`
}

// KnowledgeNotesFile mirrors knowledge_notes.json.
type KnowledgeNotesFile struct {
	Meta     *KnowledgeNotesMeta    `json:"meta,omitempty"`
	Sections map[string]SectionNote `json:"sections"`
}

// CuratedBankRef links a course's curated sub-bank membership.
type CuratedBankRef struct {
	BankID                 string   `json:"bankId"`
	SelectedIDs            []string `json:"selectedIds"`
	SynthesizedQuestionIDs []string `json:"synthesizedQuestionIds"`
}

// CourseBundle is the normalized, lazy-loaded per-course JSON artifact.
type CourseBundle struct {
	CourseID           string             `json:"courseId"`
	CourseName         string             `json:"courseName"`
	ShortName          string             `json:"shortName"`
	GeneratedAt        string             `json:"generatedAt"`
	Meta               QuestionBankMeta   `json:"meta"`
	Banks              []BankMeta         `json:"banks"`
	Chapters           []ChapterMeta      `json:"chapters"`
	Questions          []Question         `json:"questions"`
	CuratedQuestionIDs []string           `json:"curatedQuestionIds,omitempty"`
	CuratedBank        *CuratedBankRef    `json:"curatedBank,omitempty"`
	Notes              KnowledgeNotesFile `json:"notes"`
}

// VaultRun mirrors frontend VaultRun.
type VaultRun struct {
	T string `json:"t"`
	K string `json:"k,omitempty"`
}

// VaultGuideBlock mirrors frontend VaultGuideBlock.
type VaultGuideBlock struct {
	Heading string   `json:"heading"`
	Lines   []string `json:"lines"`
}

// VaultGuide mirrors frontend VaultGuide.
type VaultGuide struct {
	Title    string            `json:"title"`
	Subtitle string            `json:"subtitle,omitempty"`
	Blocks   []VaultGuideBlock `json:"blocks"`
}

// VaultComprehensiveSection mirrors frontend VaultComprehensiveSection.
type VaultComprehensiveSection struct {
	ID         string       `json:"id"`
	Title      string       `json:"title"`
	Paragraphs [][]VaultRun `json:"paragraphs"`
}

// VaultComprehensiveChapter mirrors frontend VaultComprehensiveChapter.
type VaultComprehensiveChapter struct {
	ID       string                      `json:"id"`
	Title    string                      `json:"title"`
	Sections []VaultComprehensiveSection `json:"sections"`
}

// VaultPredictedItem mirrors frontend VaultPredictedItem.
type VaultPredictedItem struct {
	ID         string       `json:"id"`
	Number     int          `json:"number"`
	Title      string       `json:"title"`
	Tips       []string     `json:"tips"`
	Paragraphs [][]VaultRun `json:"paragraphs"`
}

// VaultPredictedChapter mirrors frontend VaultPredictedChapter.
type VaultPredictedChapter struct {
	ID       string               `json:"id"`
	Title    string               `json:"title"`
	Subtitle string               `json:"subtitle,omitempty"`
	Items    []VaultPredictedItem `json:"items"`
}

// VaultSprintPoint mirrors frontend VaultSprintPoint.
type VaultSprintPoint struct {
	ID    string   `json:"id"`
	Title string   `json:"title"`
	Lines []string `json:"lines"`
}

// VaultSprintChapter mirrors frontend VaultSprintChapter.
type VaultSprintChapter struct {
	ID          string             `json:"id"`
	Title       string             `json:"title"`
	MappingNote string             `json:"mappingNote,omitempty"`
	Points      []VaultSprintPoint `json:"points"`
}

// VaultQuestion mirrors frontend VaultQuestion.
type VaultQuestion struct {
	ID           string       `json:"id"`
	BankID       string       `json:"bankId"`
	BankName     string       `json:"bankName"`
	ChapterID    string       `json:"chapterId"`
	ChapterTitle string       `json:"chapterTitle"`
	SectionID    string       `json:"sectionId"`
	SectionTitle string       `json:"sectionTitle"`
	SourceItemID string       `json:"sourceItemId"`
	ExamTip      string       `json:"examTip,omitempty"`
	Type         string       `json:"type"`
	Number       int          `json:"number"`
	Stem         string       `json:"stem"`
	Options      []OptionItem `json:"options"`
	Answer       []string     `json:"answer"`
	AnswerStr    string       `json:"answerStr"`
	Explanation  string       `json:"explanation,omitempty"`
}

// VaultPayload mirrors frontend VaultPayload.
type VaultPayload struct {
	Version            int                         `json:"version"`
	GeneratedAt        string                      `json:"generatedAt"`
	Guide              VaultGuide                  `json:"guide"`
	Comprehensive      []VaultComprehensiveChapter `json:"comprehensive"`
	Predicted          []VaultPredictedChapter     `json:"predicted"`
	Sprint             []VaultSprintChapter        `json:"sprint"`
	PredictedQuestions []VaultQuestion             `json:"predictedQuestions"`
	SprintQuestions    []VaultQuestion             `json:"sprintQuestions"`
}

// RawVaultQuestions matches scripts/vault_questions.local.json.
type RawVaultQuestions struct {
	PredictedQuestions []VaultQuestion `json:"predictedQuestions"`
	SprintQuestions    []VaultQuestion `json:"sprintQuestions"`
}

// VaultEnvelope matches frontend VaultEnvelope / decryptVaultWithRawKey format.
type VaultEnvelope struct {
	V    int    `json:"v"`
	Alg  string `json:"alg"`
	Enc  string `json:"enc"`
	Iter int    `json:"iter"`
	Salt string `json:"salt"`
	IV   string `json:"iv"`
	MAC  string `json:"mac"`
	CT   string `json:"ct"`
}

// ManifestCourseEntry describes one course in manifest.json.
type ManifestCourseEntry struct {
	ID                 string `json:"id"`
	Name               string `json:"name"`
	ShortName          string `json:"shortName"`
	BundleHash         string `json:"bundleHash"`
	BundleURL          string `json:"bundleUrl"`
	BundleBytes        int    `json:"bundleBytes"`
	VaultHash          string `json:"vaultHash"`
	VaultURL           string `json:"vaultUrl"`
	VaultBytes         int    `json:"vaultBytes"`
	QuestionCount      int    `json:"questionCount"`
	TotalQuestions     int    `json:"totalQuestions"`
	CuratedCount       int    `json:"curatedCount"`
	VaultQuestionCount int    `json:"vaultQuestionCount"`
	PatchesVersion     int    `json:"patchesVersion"`
}

// SiteManifest is emitted to data/built/manifest.json.
type SiteManifest struct {
	Version     int                   `json:"version"`
	GeneratedAt string                `json:"generatedAt"`
	Courses     []ManifestCourseEntry `json:"courses"`
}

// VaultDEKEntry holds the server-only 64-byte DEK for one course.
type VaultDEKEntry struct {
	CourseID  string `json:"courseId"`
	RawKeyB64 string `json:"rawKeyB64"`
	VaultHash string `json:"vaultHash"`
}

// VaultDEKsFile is emitted to data/built/vault_deks.json (server-only).
type VaultDEKsFile struct {
	GeneratedAt string                   `json:"generatedAt"`
	Keys        map[string]VaultDEKEntry `json:"keys"`
}

// TelemetryQuestionCatalogEntry is the text-free server catalog entry for one question.
type TelemetryQuestionCatalogEntry struct {
	Type    string   `json:"type"`
	Options []string `json:"options"`
	Answer  []string `json:"answer"`
	TextLen int      `json:"textLen"`
}

// TelemetryCourseCatalog holds all questions for one course.
type TelemetryCourseCatalog struct {
	Questions map[string]TelemetryQuestionCatalogEntry `json:"questions"`
}

// TelemetryCatalogFile is emitted to data/built/telemetry_catalog.json (server-only).
type TelemetryCatalogFile struct {
	GeneratedAt string                            `json:"generatedAt"`
	Courses     map[string]TelemetryCourseCatalog `json:"courses"`
}
