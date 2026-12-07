package http

import (
	"net/http"
	"time"

	"kwork-assistant/internal/configs"
	"kwork-assistant/internal/service"
)

func NewServer(cfg configs.Config) *http.Server {
	handler := newHandler(service.NewDraftGenerator(cfg.GroqAPIKey, cfg.GroqBaseURL, cfg.GroqModel, cfg.Stack, cfg.GitHubProjects))
	handler.projectKeywords = cfg.ProjectKeywords
	handler.minimumProjectBudget = cfg.MinimumProjectBudget
	return &http.Server{
		Addr: cfg.Address, Handler: handler.routes(), ReadHeaderTimeout: 5 * time.Second,
	}
}
