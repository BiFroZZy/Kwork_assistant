package main

import (
	"log"

	"kwork-assistant/internal/configs"
	httptransport "kwork-assistant/internal/transport/http"
)

func main() {
	cfg, err := configs.Load()
	if err != nil {
		log.Fatal(err)
	}
	server := httptransport.NewServer(cfg)
	log.Printf("Локальный сервер помощника слушает http://%s", cfg.Address)
	log.Fatal(server.ListenAndServe())
}
