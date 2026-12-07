package configs

import (
	"bufio"
	"fmt"
	"net/url"
	"os"
	"strconv"
	"strings"
	"unicode"
)

type Config struct {
	Address              string
	GroqAPIKey           string
	GroqBaseURL          string
	GroqModel            string
	Stack                string
	GitHubProjects       []string
	MinimumProjectBudget int
	ProjectKeywords      []string
}

func Load() (Config, error) {
	if err := loadDotEnv(".env"); err != nil && !os.IsNotExist(err) {
		return Config{}, fmt.Errorf("load .env: %w", err)
	}
	keywords := defaultProjectKeywords()
	if raw, exists := os.LookupEnv("PROJECT_KEYWORDS"); exists {
		keywords = splitKeywords(raw)
	}
	projects := splitGitHubProjects(os.Getenv("GITHUB_PROJECTS"))
	minimumProjectBudget := 2000
	if raw, exists := os.LookupEnv("MIN_PROJECT_BUDGET"); exists {
		parsed, err := strconv.Atoi(strings.TrimSpace(raw))
		if err != nil || parsed < 0 {
			return Config{}, fmt.Errorf("MIN_PROJECT_BUDGET must be a non-negative integer")
		}
		minimumProjectBudget = parsed
	}
	return Config{
		Address:              envOr("ADDR", "127.0.0.1:8080"),
		GroqAPIKey:           strings.TrimSpace(os.Getenv("GROQ_API_KEY")),
		GroqBaseURL:          strings.TrimRight(envOr("GROQ_BASE_URL", "https://api.groq.com/openai/v1"), "/"),
		GroqModel:            strings.TrimRight(envOr("GROQ_MODEL", "openai/gpt-oss-120b"), "\\"),
		Stack:                envOr("MY_STACK", "укажите свой стек в .env"),
		GitHubProjects:       projects,
		MinimumProjectBudget: minimumProjectBudget,
		ProjectKeywords:      keywords,
	}, nil
}

func splitGitHubProjects(raw string) []string {
	parts := strings.FieldsFunc(raw, func(r rune) bool {
		return r == ',' || r == ';' || unicode.IsSpace(r)
	})
	projects := make([]string, 0, len(parts))
	seen := make(map[string]struct{})
	for _, part := range parts {
		parsed, err := url.Parse(strings.TrimSpace(part))
		if err != nil || parsed.Scheme != "https" || !strings.EqualFold(parsed.Hostname(), "github.com") || parsed.User != nil || parsed.Port() != "" {
			continue
		}
		path := strings.Trim(parsed.EscapedPath(), "/")
		segments := strings.Split(path, "/")
		if len(segments) != 2 || segments[0] == "" || segments[1] == "" {
			continue
		}
		repo := strings.TrimSuffix(segments[1], ".git")
		if repo == "" || repo == "." || repo == ".." || segments[0] == "." || segments[0] == ".." {
			continue
		}
		link := "https://github.com/" + segments[0] + "/" + repo
		if _, ok := seen[link]; ok {
			continue
		}
		seen[link] = struct{}{}
		projects = append(projects, link)
		if len(projects) == 10 {
			break
		}
	}
	return projects
}

func defaultProjectKeywords() []string {
	return splitKeywords("telegram, телеграм, бот, сайт, лендинг, визитка, интернет-магазин, магазин, парсер, парсинг, скрипт, автоматизация, искусственный интеллект, нейросеть, chatgpt, openai, ai")
}
func splitKeywords(raw string) []string {
	parts := strings.FieldsFunc(raw, func(r rune) bool { return r == ',' || r == ';' || r == '\n' })
	keywords := make([]string, 0, len(parts))
	for _, part := range parts {
		if keyword := strings.ToLower(strings.TrimSpace(part)); keyword != "" {
			keywords = append(keywords, keyword)
		}
	}
	return keywords
}
func loadDotEnv(path string) error {
	file, err := os.Open(path)
	if err != nil {
		return err
	}
	defer file.Close()
	scanner := bufio.NewScanner(file)
	line := 0
	for scanner.Scan() {
		line++
		entry := strings.TrimSpace(scanner.Text())
		if entry == "" || strings.HasPrefix(entry, "#") {
			continue
		}
		key, value, ok := strings.Cut(entry, "=")
		if !ok || strings.TrimSpace(key) == "" {
			return fmt.Errorf("invalid .env entry on line %d", line)
		}
		key = strings.TrimSpace(key)
		value = strings.TrimSpace(value)
		value = strings.Trim(value, "\"'")
		if _, exists := os.LookupEnv(key); !exists {
			if err := os.Setenv(key, value); err != nil {
				return fmt.Errorf("set .env variable %s: %w", key, err)
			}
		}
	}
	return scanner.Err()
}
func envOr(key, fallback string) string {
	if value := strings.TrimSpace(os.Getenv(key)); value != "" {
		return value
	}
	return fallback
}
