package http

import (
	"encoding/json"
	"errors"
	"fmt"
	"html/template"
	"log"
	"net/http"
	"strings"

	"kwork-assistant/internal/service"
)

type handler struct {
	generator            *service.DraftGenerator
	projectKeywords      []string
	minimumProjectBudget int
}

func (h *handler) getSettings(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "Метод не поддерживается", http.StatusMethodNotAllowed)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"projectKeywords":      h.projectKeywords,
		"minimumProjectBudget": h.minimumProjectBudget,
	})
}

type pageData struct {
	Description string
	Draft       string
	Error       string
}

type offerRequest struct {
	ProjectID     string `json:"projectId"`
	Title         string `json:"title"`
	Description   string `json:"description"`
	DesiredPrice  int    `json:"desiredPrice"`
	MaxPrice      int    `json:"maxPrice"`
	ProfileSkills string `json:"profileSkills"`
	ProfileAbout  string `json:"profileAbout"`
}
type offerResponse struct {
	ProjectID string `json:"projectId"`
	Proposal  string `json:"proposal"`
	Price     int    `json:"price"`
	Days      int    `json:"days"`
}

var page = template.Must(template.New("page").Parse(`<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Kwork — помощник отклика</title><style>
body{font:16px system-ui,sans-serif;background:#f4f6f8;color:#18212b;margin:0;padding:32px}.wrap{max-width:850px;margin:auto}.card{background:white;border:1px solid #dfe5eb;border-radius:12px;padding:24px;margin:16px 0}textarea{box-sizing:border-box;width:100%;min-height:180px;padding:12px;border:1px solid #b9c4cf;border-radius:8px;font:inherit}button{background:#1769aa;color:#fff;border:0;border-radius:8px;padding:11px 18px;font:inherit;cursor:pointer;margin-top:12px}.draft{white-space:pre-wrap;background:#f6f8fa;padding:16px;border-radius:8px}.muted{color:#536273}.error{color:#a32222}button.secondary{background:#536273}
</style></head><body><main class="wrap"><h1>Помощник отклика для Kwork</h1>
<p class="muted">Вставьте описание проекта вручную. Приложение подготовит черновик; отправку и общение с покупателем вы выполняете сами на Kwork.</p>
<section class="card"><form method="post" action="/draft"><label for="description"><b>Описание проекта</b></label><p><textarea id="description" name="description" required maxlength="12000" placeholder="Вставьте описание задачи…">{{.Description}}</textarea></p><button type="submit">Составить черновик</button></form></section>
{{if .Error}}<section class="card error">{{.Error}}</section>{{end}}
{{if .Draft}}<section class="card"><h2>Черновик сообщения</h2><div class="draft" id="draft">{{.Draft}}</div><button class="secondary" onclick="navigator.clipboard.writeText(document.getElementById('draft').innerText).then(()=>this.textContent='Скопировано')">Скопировать текст</button></section>{{end}}
<p class="muted">Расширение работает в текущей вкладке Kwork; пароль и cookies приложению не нужны. Ключ Groq хранится локально в .env.</p></main></body></html>`))

func newHandler(generator *service.DraftGenerator) *handler {
	return &handler{generator: generator}
}

func (h *handler) index(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != "/" {
		http.NotFound(w, r)
		return
	}
	if r.Method != http.MethodGet {
		http.Error(w, "Метод не поддерживается", http.StatusMethodNotAllowed)
		return
	}
	h.render(w, pageData{})
}

func (h *handler) createDraft(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "Метод не поддерживается", http.StatusMethodNotAllowed)
		return
	}
	if err := r.ParseForm(); err != nil {
		h.render(w, pageData{Error: "Не удалось прочитать форму."})
		return
	}
	description := strings.TrimSpace(r.FormValue("description"))
	data := pageData{Description: description}
	if description == "" {
		data.Error = "Добавьте описание проекта."
		h.render(w, data)
		return
	}
	if len(description) > 12000 {
		data.Error = "Описание слишком длинное (максимум 12 000 символов)."
		h.render(w, data)
		return
	}
	draft, err := h.generator.Generate(r.Context(), description)
	if err != nil {
		log.Printf("generation error: %v", err)
		data.Error = "Не удалось получить ответ от Groq API. Проверьте GROQ_API_KEY, GROQ_BASE_URL и GROQ_MODEL в .env."
		h.render(w, data)
		return
	}
	data.Draft = draft
	h.render(w, data)
}
func (h *handler) generateOffer(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "Метод не поддерживается", http.StatusMethodNotAllowed)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 64*1024)
	var input offerRequest
	if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
		http.Error(w, "Некорректные данные проекта", http.StatusBadRequest)
		return
	}
	input.ProjectID = strings.TrimSpace(input.ProjectID)
	input.Title = strings.TrimSpace(input.Title)
	input.Description = strings.TrimSpace(input.Description)
	if input.ProjectID == "" || len(input.ProjectID) > 32 || input.Title == "" || input.Description == "" {
		http.Error(w, "Не хватает данных проекта", http.StatusBadRequest)
		return
	}
	if len(input.Title) > 500 || len(input.Description) > 12000 || len(input.ProfileSkills) > 8000 || len(input.ProfileAbout) > 12000 {
		http.Error(w, "Описание проекта слишком длинное", http.StatusBadRequest)
		return
	}
	if input.DesiredPrice < 0 || input.MaxPrice < 0 || input.DesiredPrice > 100000000 || input.MaxPrice > 100000000 {
		http.Error(w, "Некорректный бюджет проекта", http.StatusBadRequest)
		return
	}
	price, err := quotePrice(input.DesiredPrice, input.MaxPrice, h.minimumProjectBudget)
	if err != nil {
		http.Error(w, err.Error(), http.StatusUnprocessableEntity)
		return
	}
	draft, err := h.generator.GenerateOffer(r.Context(), input.Title, input.Description, input.ProfileSkills, input.ProfileAbout)
	if err != nil {
		log.Printf("offer generation error for project %s: %v", input.ProjectID, err)
		http.Error(w, "Не удалось подготовить безопасный отклик", http.StatusBadGateway)
		return
	}
	writeJSON(w, http.StatusOK, offerResponse{ProjectID: input.ProjectID, Proposal: draft.Proposal, Price: price, Days: draft.Days})
}

func quotePrice(desired, maximum, minimum int) (int, error) {
	if desired == 0 && maximum == 0 {
		return 0, errors.New("у проекта не указан бюджет")
	}
	if maximum > 0 {
		if maximum < minimum {
			return 0, fmt.Errorf("допустимая цена проекта ниже минимального порога %d рублей", minimum)
		}
		return maximum, nil
	}
	if desired < minimum {
		return 0, fmt.Errorf("бюджет проекта ниже минимального порога %d рублей", minimum)
	}
	return desired, nil
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(value); err != nil {
		log.Printf("write JSON response: %v", err)
	}
}
func (h *handler) render(w http.ResponseWriter, data pageData) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	if err := page.Execute(w, data); err != nil {
		log.Printf("render error: %v", err)
	}
}
