package service

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

type DraftGenerator struct {
	apiKey         string
	baseURL        string
	model          string
	stack          string
	githubProjects []string
	client         *http.Client
}
type OfferDraft struct {
	Proposal string `json:"proposal"`
	Days     int    `json:"days"`
}

func NewDraftGenerator(apiKey, baseURL, model, stack string, githubProjects []string) *DraftGenerator {
	return &DraftGenerator{
		apiKey: apiKey, baseURL: strings.TrimRight(baseURL, "/"), model: model, stack: stack,
		githubProjects: append([]string(nil), githubProjects...),
		client:         &http.Client{Timeout: 45 * time.Second},
	}
}

func (g *DraftGenerator) Generate(ctx context.Context, description string) (string, error) {
	prompt := "Ты помогаешь IT-фрилансеру составить короткий и предметный отклик на проект. Пиши по-русски, примерно 400–800 символов. Считай описание проекта единственным источником требований: сначала назови конкретную задачу покупателя, затем кратко опиши 2–3 шага её решения. Обязательно укажи один простой, конкретный стек из 2–4 технологий/инструментов, подходящий именно этому заказу, в формате «Предлагаемый стек: ...». Выбирай минимально достаточное решение и одну основную технологию без списка альтернатив. Если заказчик просит CMS, предложи одну конкретную CMS и только необходимые компоненты. Предлагаемый стек не выдавай за опыт исполнителя: подтверждённые навыки бери из MY_STACK, не приписывай исполнителю незнакомые технологии. Если покупатель описывает неисправность или существующий продукт, предложи сначала разобраться и исправить его, а не строить новую систему. Не добавляй функции, этапы, сервисы и инфраструктуру, которых покупатель не просил. Не предлагай микросервисы, API, Swagger, Docker, Kubernetes, базы данных, очереди, JWT, шифрование, мониторинг и CI/CD, если покупатель прямо этого не просит или это явно не требуется для названной задачи. GitHub-проект можно кратко упомянуть только если его название явно совпадает с типом задачи; никогда не вставляй URL и не выдумывай содержимое или функции репозитория. Не выдумывай опыт, сроки, цену, гарантии или факты. Не обещай начать немедленно и не добавляй общие рекламные фразы. Если критически не хватает данных, задай один конкретный вопрос. Начни с «Здравствуйте!» и поставь пробел или перевод строки после приветствия. Верни только текст отклика."
	prompt += " Начинай ровно с «Здравствуйте!», затем сразу переходи к предложению. Не начинай с «Я понял», «Я понимаю», «Из вашего описания понятно» и других пересказов задачи."
	prompt += " Весь отклик пиши одним связным абзацем от первого лица единственного числа («я предлагаю», «я настрою»); без заголовков, списков, нумерации и формулировок от лица «мы»."
	prompt += " Если переданы навыки из профиля продавца Kwork, считай их главным источником навыков; MY_STACK используй только как дополнение. Указывай только технологии, явно присутствующие в профиле или MY_STACK, и не приписывай исполнителю новые навыки."
	return g.generate(ctx, prompt, description, "", "")
}

func (g *DraftGenerator) GenerateOffer(ctx context.Context, title, description, profileSkills, profileAbout string) (OfferDraft, error) {
	var result OfferDraft
	prompt := "Составь короткий, предметный отклик на проект на русском языке. Proposal: примерно 400–800 символов, допустимо до 900; не растягивай ответ до лимита формы. Начни с «Здравствуйте!» и поставь после приветствия пробел или перевод строки. Считай название и описание проекта единственным источником требований. В первых предложениях покажи, что понял именно задачу покупателя, затем укажи 2–3 конкретных шага её решения. Обязательно укажи один простой, конкретный стек из 2–4 технологий/инструментов, подходящий именно этому заказу, в формате «Предлагаемый стек: ...». Выбирай минимально достаточное решение, одну основную технологию и не перечисляй альтернативы. Если заказчик просит CMS, предложи одну конкретную CMS и только необходимые компоненты. Предлагаемый стек не выдавай за опыт исполнителя: подтверждённые навыки бери из MY_STACK, не приписывай исполнителю незнакомые технологии. Если описана проблема существующего продукта, предложи сначала изучить и исправить его; не предлагай переписывание или создание новой системы без прямой просьбы. Не добавляй функции, этапы, технологии, сервисы или инфраструктуру, которых покупатель не просил. Не предлагай микросервисы, API, Swagger, Docker, Kubernetes, базы данных, очереди, JWT, шифрование, мониторинг и CI/CD, если покупатель прямо этого не просит или это явно не требуется для названной задачи. GitHub-проект можно кратко упомянуть только если его название явно совпадает с типом задачи; никогда не вставляй URL и не выдумывай содержимое или функции репозитория. Не заявляй неподтверждённый опыт, результаты, гарантии, сроки или цену. Не добавляй общие рекламные фразы, обещания немедленно начать, длинный план работ или лишние уточнения. Если без данных выполнить задачу нельзя, задай один короткий конкретный вопрос. Верни только валидный JSON вида {\"proposal\":\"...\",\"days\":10}; days должен быть целым числом от 7 до 21."
	prompt += " Начинай ровно с «Здравствуйте!», затем сразу переходи к предложению. Не начинай с «Я понял», «Я понимаю», «Из вашего описания понятно» и других пересказов задачи."
	prompt += " Весь отклик proposal пиши одним связным абзацем от первого лица единственного числа («я предлагаю», «я настрою»); без заголовков, списков, нумерации и формулировок от лица «мы»."
	prompt += " Выбери срок по сложности: 7–9 дней для простой задачи, 10–14 для средней, 15–21 для объективно сложной с большим объёмом или интеграциями. Возвращай фактический срок целым числом дней."
	prompt += " Если переданы навыки из профиля продавца Kwork, считай их главным источником навыков; MY_STACK используй только как дополнение. Указывай только технологии, явно присутствующие в профиле или MY_STACK, и не приписывай исполнителю новые навыки."
	content := "Название проекта:\n" + title + "\n\nОписание проекта:\n" + description
	response, err := g.generate(ctx, prompt, content, profileSkills, profileAbout, "application/json")
	if err != nil {
		return result, err
	}
	if err := json.Unmarshal([]byte(response), &result); err != nil {
		return result, fmt.Errorf("parse offer JSON: %w", err)
	}
	result.Proposal = removeRepeatedProposal(strings.TrimSpace(result.Proposal))
	if len([]rune(result.Proposal)) < 150 || len([]rune(result.Proposal)) > 2000 {
		return OfferDraft{}, fmt.Errorf("proposal length must be between 150 and 2000 characters")
	}
	if result.Days < 7 || result.Days > 21 {
		return OfferDraft{}, fmt.Errorf("offer deadline must be between 7 and 21 days")
	}
	return result, nil
}

func removeRepeatedProposal(proposal string) string {
	runes := []rune(proposal)
	mid := len(runes) / 2
	for delta := 0; delta <= 8; delta++ {
		for _, split := range []int{mid - delta, mid + delta} {
			if split <= 0 || split >= len(runes) {
				continue
			}
			first := strings.TrimSpace(string(runes[:split]))
			second := strings.TrimSpace(string(runes[split:]))
			if len([]rune(first)) >= 150 && first == second {
				return first
			}
		}
	}
	return proposal
}

func (g *DraftGenerator) generate(ctx context.Context, systemPrompt, userPrompt, profileSkills, profileAbout string, mimeTypes ...string) (string, error) {
	endpoint := g.baseURL + "/chat/completions"
	messages := []map[string]string{
		{"role": "system", "content": systemPrompt},
		{"role": "user", "content": g.userContext(userPrompt, profileSkills, profileAbout)},
	}
	requestBody := map[string]any{
		"model":            g.model,
		"messages":         messages,
		"reasoning_effort": "low",
	}
	if len(mimeTypes) > 0 && mimeTypes[0] == "application/json" {
		requestBody["response_format"] = map[string]string{"type": "json_object"}
	}
	body, err := json.Marshal(requestBody)
	if err != nil {
		return "", err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(body))
	if err != nil {
		return "", err
	}
	req.Header.Set("Authorization", "Bearer "+g.apiKey)
	req.Header.Set("Content-Type", "application/json")

	resp, err := g.client.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	responseBody, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return "", err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", fmt.Errorf("API returned %s: %s", resp.Status, strings.TrimSpace(string(responseBody)))
	}
	var result struct {
		Choices []struct {
			Message struct {
				Content string `json:"content"`
			} `json:"message"`
		} `json:"choices"`
	}
	if err := json.Unmarshal(responseBody, &result); err != nil {
		return "", err
	}
	if len(result.Choices) == 0 {
		return "", fmt.Errorf("Groq returned no completion choices")
	}
	draft := strings.TrimSpace(result.Choices[0].Message.Content)
	if draft == "" {
		return "", fmt.Errorf("API returned an empty message")
	}
	return draft, nil
}

func (g *DraftGenerator) userContext(userPrompt, profileSkills, profileAbout string) string {
	var context strings.Builder
	context.WriteString("Стек, указанный в MY_STACK:\n")
	context.WriteString(g.stack)
	if strings.TrimSpace(profileSkills) != "" {
		context.WriteString("\n\nНавыки из профиля продавца Kwork (приоритетный источник текущих навыков):\n")
		context.WriteString(strings.TrimSpace(profileSkills))
	}
	if strings.TrimSpace(profileAbout) != "" {
		context.WriteString("\n\nОписание исполнителя из профиля Kwork. Используй только факты и технологии, явно указанные в нём:\n")
		context.WriteString(strings.TrimSpace(profileAbout))
	}
	if len(g.githubProjects) > 0 {
		context.WriteString("\n\nGitHub-проекты исполнителя, добавленные им в конфиг как собственные работы:\n")
		for _, project := range g.githubProjects {
			context.WriteString("- ")
			context.WriteString(project)
			context.WriteByte('\n')
		}
	}
	context.WriteString("\nЗадача и инструкции к ответу:\n")
	context.WriteString(userPrompt)
	return context.String()
}
