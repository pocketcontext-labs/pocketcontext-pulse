package main

const dropHTTPPort = 8080

func dropManifest() object {
	return object{
		"schema":         "drop.manifest/v1",
		"app":            "pc-pulse",
		"version":        "0.1.1",
		"display_name":   "PC Pulse",
		"summary":        "Live polling and moderated audience Q&A.",
		"http_port":      dropHTTPPort,
		"hook_port":      0,
		"health":         "tcp",
		"readiness_path": "/healthz",
		"hooks":          []string{},
		"requires":       []string{"persistent_volume"},
		"minimum":        object{"memory_mib": 256, "cpu_quarters": 1, "disk_mib": 2048},
	}
}
