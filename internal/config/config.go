package config

import (
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
)

type Config struct {
	Port                   string
	BootID                 string
	StartedAt              time.Time
	IsRender               bool
	CORSAllowOrigins       []string
	TrustProxyHeaders      bool
	TrustCloudflareHeaders bool
	OperatorToken          string
	PGAppDSN               string
	PGDirectHAProxyDSN     string
	PGReaderDSN            string
	PGSuperPassword        string
	CooldownSeconds        int
	MaxRunDurationSeconds  int
	MinMemoryHeadroomMB    int64
	EtcdURL                string
	EtcdProxyURL           string
	PatroniAURL            string
	PatroniBURL            string
	ToxiproxyURL           string
	HAProxyStatsURL        string
	GitHubRepoURL          string
}

func Load() Config {
	port := strings.TrimSpace(os.Getenv("PORT"))
	if port == "" {
		port = "8080"
	}

	originsRaw := strings.TrimSpace(os.Getenv("CORS_ALLOW_ORIGINS"))
	var origins []string
	if originsRaw == "" {
		origins = []string{"http://localhost:5173", "http://127.0.0.1:5173"}
	} else {
		for _, o := range strings.Split(originsRaw, ",") {
			o = strings.TrimSpace(strings.TrimRight(o, "/"))
			if o != "" {
				origins = append(origins, o)
			}
		}
	}

	cooldown := envInt("FC_COOLDOWN_SECONDS", 15)
	maxDur := envInt("FC_MAX_RUN_DURATION_SECONDS", 120)
	headroom := int64(envInt("FC_MEMORY_HEADROOM_MIN_MB", 48))

	isRender := os.Getenv("RENDER") == "true"
	trustProxy := strings.EqualFold(os.Getenv("TRUST_PROXY_HEADERS"), "true") || isRender
	trustCF := strings.EqualFold(os.Getenv("TRUST_CLOUDFLARE_HEADERS"), "true")

	repoURL := strings.TrimSpace(os.Getenv("GITHUB_REPO_URL"))
	if repoURL == "" {
		repoURL = "https://github.com/nachiketkul10-07/FailoverCheck"
	}

	return Config{
		Port:                   port,
		BootID:                 uuid.NewString(),
		StartedAt:              time.Now().UTC(),
		IsRender:               isRender,
		CORSAllowOrigins:       origins,
		TrustProxyHeaders:      trustProxy,
		TrustCloudflareHeaders: trustCF,
		OperatorToken:          strings.TrimSpace(os.Getenv("FC_OPERATOR_TOKEN")),
		PGAppDSN:               os.Getenv("FC_PG_DSN"),
		PGDirectHAProxyDSN:     os.Getenv("FC_PG_DIRECT_HAPROXY_DSN"),
		PGReaderDSN:            os.Getenv("FC_PG_READER_DSN"),
		PGSuperPassword:        os.Getenv("FC_SUPER_PASSWORD"),
		CooldownSeconds:        cooldown,
		MaxRunDurationSeconds:  maxDur,
		MinMemoryHeadroomMB:    headroom,
		EtcdURL:                "http://127.0.0.1:2379",
		EtcdProxyURL:           "http://127.0.0.1:12379",
		PatroniAURL:            "http://127.0.0.1:8008",
		PatroniBURL:            "http://127.0.0.1:8009",
		ToxiproxyURL:           "http://127.0.0.1:8474",
		HAProxyStatsURL:        "http://127.0.0.1:7000/stats;csv",
		GitHubRepoURL:          repoURL,
	}
}

func envInt(key string, fallback int) int {
	v := strings.TrimSpace(os.Getenv(key))
	if v == "" {
		return fallback
	}
	n, err := strconv.Atoi(v)
	if err != nil || n <= 0 {
		return fallback
	}
	return n
}
