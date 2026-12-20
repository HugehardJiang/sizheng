package main

import (
	"flag"
	"fmt"
	"log"
	"os"
)

func main() {
	var opts PackOptions
	flag.StringVar(&opts.MayuanDir, "mayuan", `F:\Projects\mayuan`, "Path to legacy mayuan repository")
	flag.StringVar(&opts.XigaiDir, "xigai", `F:\Projects\xigai`, "Path to legacy xigai repository")
	flag.StringVar(&opts.OutDir, "out", `./data/built`, "Output directory for content-hashed course bundles")
	flag.StringVar(&opts.MayuanLegacyPasscode, "mayuan-legacy-passcode", os.Getenv("MAYUAN_VAULT_PASSCODE"), "Optional legacy passcode to decrypt mayuan/src/data/vault.enc.json")
	flag.StringVar(&opts.XigaiLegacyPasscode, "xigai-legacy-passcode", os.Getenv("XIGAI_VAULT_PASSCODE"), "Optional legacy passcode to decrypt xigai/src/data/vault.enc.json")
	flag.Parse()

	res, err := PackAll(opts)
	if err != nil {
		log.Fatalf("sizheng-pack failed: %v", err)
	}

	fmt.Printf("sizheng-pack completed -> %s\n", opts.OutDir)
	for _, c := range res.Manifest.Courses {
		fmt.Printf("  %-8s base=%d curated=%d vault=%d bundle=%s (%d B) vault=%s (%d B)\n",
			c.ID, c.TotalQuestions, c.CuratedCount, c.VaultQuestionCount,
			c.BundleHash, c.BundleBytes, c.VaultHash, c.VaultBytes)
	}
}
