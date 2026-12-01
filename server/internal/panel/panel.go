// Package panel serves the embedded admin web UI (single-file static build,
// no external asset dependencies).
package panel

import (
	"embed"
	"io/fs"
	"net/http"
)

//go:embed static/index.html
var files embed.FS

// Handler serves the embedded admin panel.
func Handler() http.Handler {
	sub, err := fs.Sub(files, "static")
	if err != nil {
		panic(err) // build-time embed; cannot fail at runtime
	}
	return http.FileServer(http.FS(sub))
}
