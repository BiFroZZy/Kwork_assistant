package http

import "net/http"

func (h *handler) routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/", h.index)
	mux.HandleFunc("/draft", h.createDraft)
	mux.HandleFunc("/automation/generate", h.generateOffer)
	mux.HandleFunc("/automation/settings", h.getSettings)
	return mux
}
