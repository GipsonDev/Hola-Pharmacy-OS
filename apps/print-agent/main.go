// Hola print agent: a small local service on each counter PC that lets the
// POS web app print ESC/POS receipts and ZPL labels, which browsers cannot do
// reliably. It listens on localhost only and accepts requests only from the
// configured POS origins.
//
// Printers are reached over raw TCP (port 9100, most network and USB-server
// printers). USB/serial drivers are added per hardware chosen in the Phase 0 bake-off.
package main

import (
	"errors"
	"flag"
	"io"
	"log"
	"net"
	"net/http"
	"strings"
	"time"
)

const maxJobBytes = 256 << 10 // 256 KiB is far above any receipt or label

type config struct {
	allowedOrigins map[string]bool
	receiptPrinter string // host:port
	labelPrinter   string // host:port
}

func main() {
	addr := flag.String("listen", "127.0.0.1:9311", "listen address (keep it on localhost)")
	origins := flag.String("origins", "http://localhost:5174", "comma-separated POS origins allowed to print")
	receipt := flag.String("receipt-printer", "", "receipt printer host:port (raw ESC/POS)")
	label := flag.String("label-printer", "", "label printer host:port (raw ZPL)")
	flag.Parse()

	cfg := config{allowedOrigins: map[string]bool{}, receiptPrinter: *receipt, labelPrinter: *label}
	for _, o := range strings.Split(*origins, ",") {
		if o = strings.TrimSpace(o); o != "" {
			cfg.allowedOrigins[o] = true
		}
	}
	log.Printf("print agent listening on %s", *addr)
	log.Fatal(http.ListenAndServe(*addr, newHandler(cfg, sendTCP)))
}

type sender func(target string, job []byte) error

func newHandler(cfg config, send sender) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"status":"ok"}`))
	})
	mux.HandleFunc("POST /print/receipt", printTo(cfg.receiptPrinter, send))
	mux.HandleFunc("POST /print/label", printTo(cfg.labelPrinter, send))
	return withOriginCheck(cfg, mux)
}

func withOriginCheck(cfg config, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := r.Header.Get("Origin")
		if origin != "" && !cfg.allowedOrigins[origin] {
			http.Error(w, "origin not allowed", http.StatusForbidden)
			return
		}
		if origin != "" {
			w.Header().Set("Access-Control-Allow-Origin", origin)
			w.Header().Set("Vary", "Origin")
			w.Header().Set("Access-Control-Allow-Methods", "GET, POST")
			w.Header().Set("Access-Control-Allow-Headers", "Content-Type")
		}
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		// Printing changes the physical world: require a known origin for it.
		if r.Method == http.MethodPost && origin == "" {
			http.Error(w, "origin required", http.StatusForbidden)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func printTo(target string, send sender) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if target == "" {
			http.Error(w, "printer not configured", http.StatusServiceUnavailable)
			return
		}
		job, err := io.ReadAll(io.LimitReader(r.Body, maxJobBytes+1))
		if err != nil || len(job) == 0 {
			http.Error(w, "empty print job", http.StatusBadRequest)
			return
		}
		if len(job) > maxJobBytes {
			http.Error(w, "print job too large", http.StatusRequestEntityTooLarge)
			return
		}
		if err := send(target, job); err != nil {
			log.Printf("print to %s failed: %v", target, err)
			http.Error(w, "printer unreachable", http.StatusBadGateway)
			return
		}
		w.WriteHeader(http.StatusAccepted)
	}
}

func sendTCP(target string, job []byte) error {
	conn, err := net.DialTimeout("tcp", target, 3*time.Second)
	if err != nil {
		return err
	}
	defer conn.Close()
	_ = conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
	n, err := conn.Write(job)
	if err == nil && n != len(job) {
		err = errors.New("short write")
	}
	return err
}
