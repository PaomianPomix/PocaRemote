// Command pocactl is the PocaRemote admin/control CLI + local panel proxy.
//
// Design intent: the control side never talks to the server's web port with
// a browser directly. Two access modes:
//   1. pure CLI over the API (scriptable, no browser at all)
//   2. `pocactl panel` — reverse proxy serving the REMOTE panel on
//      http://localhost:7777 so the browser only ever talks to localhost.
//
// Credentials are stored in ~/.pocaremote/credentials.json (server + token).
package main

import (
	"bytes"
	"crypto/tls"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"golang.org/x/term"
)

type credentials struct {
	Server string `json:"server"`
	Token  string `json:"token"`
	User   string `json:"user"`
	Expiry int64  `json:"expires_at"`
}

var (
	flagServer = flag.String("server", "", "server base url, e.g. https://poca.example.org:8443 (or set POCA_SERVER)")
	flagInsecure = flag.Bool("k", false, "skip TLS verification (self-signed server certs)")
)

// httpClient skips TLS verify when -k (self-signed IP certs; auth is the
// bearer token; cert pinning is the planned upgrade).
func httpClient() *http.Client {
	tr := &http.Transport{}
	if *flagInsecure {
		tr.TLSClientConfig = &tls.Config{InsecureSkipVerify: true}
	}
	return &http.Client{Timeout: 15 * time.Second, Transport: tr}
}

func main() {
	flag.Parse()
	args := flag.Args()
	if len(args) == 0 {
		usage()
		os.Exit(2)
	}
	cmd, rest := args[0], args[1:]
	switch cmd {
	case "login":
		cmdLogin(rest)
	case "panel":
		cmdPanel(rest)
	case "me":
		apiGet("/api/me")
	case "audit":
		limit := "150"
		if len(rest) > 0 {
			limit = rest[0]
		}
		apiGet("/api/audit?limit=" + limit)
	case "devices":
		cmdDevices(rest)
	case "groups":
		cmdGroups(rest)
	case "users":
		cmdUsers(rest)
	case "caps":
		cmdCaps(rest)
	case "session":
		cmdSession(rest)
	case "-h", "--help", "help":
		usage()
	default:
		fmt.Fprintf(os.Stderr, "unknown command: %s\n\n", cmd)
		usage()
		os.Exit(2)
	}
}

func usage() {
	fmt.Print(`pocactl — PocaRemote 管理控制台（无需浏览器直连服务器）

用法: pocactl --server <url> <command> [args]
     server 也可由环境变量 POCA_SERVER 或 login 时保存的凭据提供。

命令:
  login <用户名>                 登录并保存凭据（密码隐藏输入）
  me                             当前身份
  panel [--listen :7777]         本地面板代理: 浏览器访问 http://localhost:7777
                                 (面板来自服务器, 浏览器只连 localhost)
  devices list                   设备列表（在线/批准状态）
  devices add <名称> [windows|linux] [--owner <uid>]
                                 登记设备并显示一次性 device_token
  devices approve|revoke <id>    批准/吊销设备
  devices del <id>               删除设备
  groups list|add <名称>|del <id>
  users list
  users add <名称> [--pass 密码] [--role admin|member] [--group <gid>]
  users disable|enable <id>     禁用/启用用户
  caps show <kind> <id>          能力矩阵 (kind=user|group|device)
  caps allow|deny|clear <kind> <id> <cap_key>
                                 三层覆盖: device > group > user > 默认全开
  session request <host_id>      请求控制会话（返回票据/scope/TURN 凭据）
  audit [limit]                  审计日志
`)
}

// ---------- credentials ----------

func credPath() string {
	home, err := os.UserHomeDir()
	if err != nil {
		home = "."
	}
	return filepath.Join(home, ".pocaremote", "credentials.json")
}

func loadCreds() (*credentials, error) {
	b, err := os.ReadFile(credPath())
	if err != nil {
		return nil, err
	}
	var c credentials
	if err := json.Unmarshal(b, &c); err != nil {
		return nil, err
	}
	return &c, nil
}

func saveCreds(c *credentials) error {
	if err := os.MkdirAll(filepath.Dir(credPath()), 0o700); err != nil {
		return err
	}
	b, _ := json.MarshalIndent(c, "", "  ")
	return os.WriteFile(credPath(), b, 0o600)
}

func serverBase() string {
	if *flagServer != "" {
		return strings.TrimRight(*flagServer, "/")
	}
	if v := os.Getenv("POCA_SERVER"); v != "" {
		return strings.TrimRight(v, "/")
	}
	if c, err := loadCreds(); err == nil && c.Server != "" {
		return c.Server
	}
	fmt.Fprintln(os.Stderr, "未指定服务器: 使用 --server 或 POCA_SERVER 或先 login")
	os.Exit(2)
	return ""
}

func authedToken() string {
	c, err := loadCreds()
	if err != nil || c.Token == "" {
		fmt.Fprintln(os.Stderr, "未登录: 先执行 pocactl login <用户名>")
		os.Exit(2)
	}
	return c.Token
}

// ---------- http helpers ----------

func request(method, path string, body any, needAuth bool) (int, []byte) {
	base := serverBase()
	var rdr io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rdr = bytes.NewReader(b)
	}
	req, err := http.NewRequest(method, base+path, rdr)
	if err != nil {
		fatal("bad request: %v", err)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if needAuth {
		req.Header.Set("Authorization", "Bearer "+authedToken())
	}
	client := httpClient()
	resp, err := client.Do(req)
	if err != nil {
		fatal("request failed: %v\n(服务器可达? 端口已放行?)", err)
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, data
}

func fatal(f string, a ...any) {
	fmt.Fprintf(os.Stderr, "错误: "+f+"\n", a...)
	os.Exit(1)
}

func pretty(code int, data []byte) {
	var out bytes.Buffer
	if json.Indent(&out, data, "", "  ") == nil {
		fmt.Printf("[%d]\n%s\n", code, out.String())
	} else {
		fmt.Printf("[%d] %s\n", code, string(data))
	}
}

func mustOK(code int, data []byte) {
	if code >= 300 {
		fatal("HTTP %d: %s", code, string(data))
	}
}

func apiGet(path string) {
	code, data := request("GET", path, nil, true)
	pretty(code, data)
}

func apiPrint(code int, data []byte) {
	mustOK(code, data)
	pretty(code, data)
}

// ---------- commands ----------

func cmdLogin(args []string) {
	if len(args) < 1 {
		fatal("用法: pocactl login <用户名>")
	}
	name := args[0]
	fmt.Print("密码: ")
	b, err := term.ReadPassword(int(os.Stdin.Fd()))
	fmt.Println()
	if err != nil {
		fatal("读取密码失败: %v", err)
	}
	code, data := request("POST", "/api/auth/login", map[string]string{
		"name": name, "password": string(b),
	}, false)
	mustOK(code, data)
	var resp struct {
		Token     string `json:"token"`
		ExpiresAt int64  `json:"expires_at"`
		User      struct {
			Name string `json:"name"`
			Role string `json:"role"`
		} `json:"user"`
	}
	if err := json.Unmarshal(data, &resp); err != nil {
		fatal("解析响应: %v", err)
	}
	saveCreds(&credentials{
		Server: serverBase(), Token: resp.Token, User: resp.User.Name, Expiry: resp.ExpiresAt,
	})
	fmt.Printf("登录成功: %s (%s)，凭据已保存到 %s\n", resp.User.Name, resp.User.Role, credPath())
}

func cmdDevices(args []string) {
	if len(args) == 0 {
		fatal("用法: devices list|add|approve|revoke|del ...")
	}
	sub, rest := args[0], args[1:]
	switch sub {
	case "list":
		apiGet("/api/devices")
	case "add":
		fs := flag.NewFlagSet("devices add", flag.ExitOnError)
		owner := fs.Int64("owner", 0, "owner user id (default: self)")
		plat := fs.String("platform", "", "windows|linux|mac")
		fs.Parse(rest)
		if fs.NArg() < 1 {
			fatal("用法: devices add <名称> [--platform linux] [--owner uid]")
		}
		body := map[string]any{"name": fs.Arg(0), "platform": *plat, "owner_user_id": *owner}
		code, data := request("POST", "/api/devices", body, true)
		mustOK(code, data)
		var dev struct {
			ID          int64  `json:"id"`
			Name        string `json:"name"`
			DeviceToken string `json:"device_token"`
		}
		json.Unmarshal(data, &dev)
		fmt.Printf("设备已登记 #%d %s\n⚠ 设备令牌仅显示一次，立即保存:\n%s\n配置 agent:\n  pocahost-agent --server ws://HOST/api/ws --token <上面的令牌>\n",
			dev.ID, dev.Name, dev.DeviceToken)
	case "approve", "revoke":
		if len(rest) < 1 {
			fatal("用法: devices %s <id>", sub)
		}
		code, data := request("POST", "/api/devices/"+rest[0]+"/"+sub, nil, true)
		apiPrint(code, data)
	case "del":
		if len(rest) < 1 {
			fatal("用法: devices del <id>")
		}
		code, data := request("DELETE", "/api/devices/"+rest[0], nil, true)
		apiPrint(code, data)
	default:
		fatal("未知子命令 %s", sub)
	}
}

func cmdGroups(args []string) {
	if len(args) == 0 {
		fatal("用法: groups list|add <名称>|del <id>")
	}
	sub, rest := args[0], args[1:]
	switch sub {
	case "list":
		apiGet("/api/groups")
	case "add":
		if len(rest) < 1 {
			fatal("用法: groups add <名称>")
		}
		code, data := request("POST", "/api/groups", map[string]string{"name": rest[0]}, true)
		apiPrint(code, data)
	case "del":
		if len(rest) < 1 {
			fatal("用法: groups del <id>")
		}
		code, data := request("DELETE", "/api/groups/"+rest[0], nil, true)
		apiPrint(code, data)
	}
}

func cmdUsers(args []string) {
	if len(args) == 0 {
		fatal("用法: users list|add ...|disable|enable <id>")
	}
	sub, rest := args[0], args[1:]
	switch sub {
	case "list":
		apiGet("/api/users")
	case "add":
		fs := flag.NewFlagSet("users add", flag.ExitOnError)
		pass := fs.String("pass", "", "password")
		role := fs.String("role", "member", "admin|member")
		group := fs.Int64("group", 0, "group id")
		fs.Parse(rest)
		if fs.NArg() < 1 || *pass == "" {
			fatal("用法: users add <名称> --pass 密码 [--role admin] [--group gid]")
		}
		body := map[string]any{"name": fs.Arg(0), "password": *pass, "role": *role}
		if *group > 0 {
			body["group_id"] = *group
		}
		code, data := request("POST", "/api/users", body, true)
		apiPrint(code, data)
	case "disable", "enable":
		if len(rest) < 1 {
			fatal("用法: users %s <id>", sub)
		}
		body := map[string]bool{"disabled": sub == "disable"}
		code, data := request("PATCH", "/api/users/"+rest[0], body, true)
		apiPrint(code, data)
	default:
		fatal("未知子命令 %s", sub)
	}
}

func cmdCaps(args []string) {
	if len(args) < 2 {
		fatal("用法: caps show <kind> <id>   |   caps allow|deny|clear <kind> <id> <cap_key>")
	}
	sub := args[0]
	switch sub {
	case "show":
		code, data := request("GET", fmt.Sprintf("/api/capabilities?kind=%s&id=%s", args[1], args[2]), nil, true)
		mustOK(code, data)
		var resp struct {
			Entries []struct {
				Key      string `json:"key"`
				Desc     string `json:"desc"`
				State    string `json:"state"`
				Source   string `json:"source"`
				Effective bool  `json:"effective"`
			} `json:"entries"`
		}
		json.Unmarshal(data, &resp)
		fmt.Printf("%-6s %-24s %-10s %-8s %s\n", "STATE", "KEY", "SOURCE", "ALLOWED", "DESC")
		for _, e := range resp.Entries {
			fmt.Printf("%-6s %-24s %-10s %-8v %s\n", e.State, e.Key, e.Source, e.Effective, e.Desc)
		}
	case "allow", "deny":
		if len(args) < 4 {
			fatal("用法: caps %s <kind> <id> <cap_key>", sub)
		}
		code, data := request("PUT",
			fmt.Sprintf("/api/capabilities/%s/%s/%s", args[1], args[2], args[3]),
			map[string]bool{"allow": sub == "allow"}, true)
		apiPrint(code, data)
	case "clear":
		if len(args) < 4 {
			fatal("用法: caps clear <kind> <id> <cap_key>")
		}
		code, data := request("PUT",
			fmt.Sprintf("/api/capabilities/%s/%s/%s", args[1], args[2], args[3]),
			map[string]any{"allow": nil}, true)
		apiPrint(code, data)
	default:
		fatal("未知子命令 %s", sub)
	}
}

func cmdSession(args []string) {
	if len(args) < 2 || args[0] != "request" {
		fatal("用法: session request <host_device_id>")
	}
	code, data := request("POST", "/api/session/request",
		map[string]any{"host_device_id": atoi(args[1])}, true)
	apiPrint(code, data)
}

func atoi(s string) int64 {
	var v int64
	fmt.Sscanf(s, "%d", &v)
	return v
}

// cmdPanel runs a local reverse proxy: browser hits localhost only; every
// path (panel assets + /api + /api/ws websocket) is forwarded to the server.
func cmdPanel(args []string) {
	fs := flag.NewFlagSet("panel", flag.ExitOnError)
	listen := fs.String("listen", "127.0.0.1:7777", "local listen address")
	fs.Parse(args)

	base := serverBase()
	target, err := url.Parse(base)
	if err != nil {
		fatal("bad server url: %v", err)
	}
	proxy := httputil.NewSingleHostReverseProxy(target)
	// keep original Host so virtual-host middleboxes behave; strip hop headers
	orig := proxy.Director
	proxy.Director = func(r *http.Request) {
		orig(r)
		r.Host = target.Host
	}

	// TLS to origin (skip verify when -k for self-signed IP certs)
	tr := &http.Transport{}
	if *flagInsecure {
		tr.TLSClientConfig = &tls.Config{InsecureSkipVerify: true}
	}
	proxy.Transport = tr

	fmt.Printf("本地面板: http://%s/panel/   →  转发到 %s\n(浏览器只访问 localhost; Ctrl-C 退出)\n",
		*listen, base)
	srv := &http.Server{Addr: *listen, Handler: proxy}
	if err := srv.ListenAndServe(); err != nil {
		fatal("面板代理退出: %v", err)
	}
}
