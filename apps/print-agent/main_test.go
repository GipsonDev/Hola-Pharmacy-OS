package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func testHandler(sent *[]byte) http.Handler {
	cfg := config{allowedOrigins: map[string]bool{"http://localhost:5174": true}, receiptPrinter: "printer:9100"}
	return newHandler(cfg, func(_ string, job []byte) error { *sent = job; return nil })
}

func TestPrintFromAllowedOrigin(t *testing.T) {
	var sent []byte
	req := httptest.NewRequest(http.MethodPost, "/print/receipt", strings.NewReader("\x1b@Hello"))
	req.Header.Set("Origin", "http://localhost:5174")
	rec := httptest.NewRecorder()
	testHandler(&sent).ServeHTTP(rec, req)
	if rec.Code != http.StatusAccepted || string(sent) != "\x1b@Hello" {
		t.Fatalf("got %d, sent %q", rec.Code, sent)
	}
}

func TestRejectsOtherOriginsAndMissingOrigin(t *testing.T) {
	for _, origin := range []string{"https://evil.example", ""} {
		var sent []byte
		req := httptest.NewRequest(http.MethodPost, "/print/receipt", strings.NewReader("x"))
		if origin != "" {
			req.Header.Set("Origin", origin)
		}
		rec := httptest.NewRecorder()
		testHandler(&sent).ServeHTTP(rec, req)
		if rec.Code != http.StatusForbidden || sent != nil {
			t.Fatalf("origin %q: got %d", origin, rec.Code)
		}
	}
}

func TestUnconfiguredPrinter(t *testing.T) {
	var sent []byte
	req := httptest.NewRequest(http.MethodPost, "/print/label", strings.NewReader("^XA^XZ"))
	req.Header.Set("Origin", "http://localhost:5174")
	rec := httptest.NewRecorder()
	testHandler(&sent).ServeHTTP(rec, req)
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("got %d", rec.Code)
	}
}
