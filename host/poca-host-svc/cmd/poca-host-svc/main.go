// Command poca-host-svc is the PocaRemote protected host service.
//
// It is installed as the LocalSystem service "PocaHostSvc" in
// %ProgramFiles%\PocaRemote and owns exactly one thing: launching a protected
// sunshine.exe as SYSTEM inside the active console session, on request from the
// per-user poca-console daemon over a token-authenticated loopback TCP
// protocol. It deliberately has no shell, no file API, no registry API and no
// arbitrary-exec interface.
//
// Usage:
//
//	sc.exe start PocaHostSvc            installed Windows service (LocalSystem)
//	poca-host-svc.exe --console [--config <path>] [--dry-run]
//	poca-host-svc.exe --version
//
// `--console` runs the exact same protocol server in the foreground without
// installing anything. It is meant for protocol/state tests: without LocalSystem
// a real start-sunshine returns a clear error while status/stop stay testable.
// `--dry-run` additionally swaps the SYSTEM launcher for a simulated one.
package main

import (
	"flag"
	"fmt"
	"log"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"

	"github.com/pocaremote/host/poca-host-svc/internal/config"
	"github.com/pocaremote/host/poca-host-svc/internal/control"
	"github.com/pocaremote/host/poca-host-svc/internal/sunshine"
)

func main() {
	os.Exit(run(os.Args[1:]))
}

func run(argv []string) int {
	flags := flag.NewFlagSet("poca-host-svc", flag.ContinueOnError)
	flags.SetOutput(os.Stderr)
	console := flags.Bool("console", false, "前台控制台模式（调试/协议自测；不需要安装服务）")
	configPath := flags.String("config", "", "控制台模式下 service.json 的路径（默认 %ProgramData%\\PocaRemote\\service.json）")
	dataDir := flags.String("data-dir", "", "控制台模式下覆盖数据目录（测试用；service.json 默认放在该目录）")
	installDir := flags.String("install-dir", "", "控制台模式下覆盖受保护安装目录（默认本程序所在目录）")
	simulate := flags.Bool("dry-run", false, "控制台模式：用模拟进程替代真实 CreateProcessAsUser（仅自测）")
	showVersion := flags.Bool("version", false, "打印版本并退出")
	flags.Usage = func() {
		fmt.Fprintf(os.Stderr, "用法：poca-host-svc.exe [选项]\n")
		flags.PrintDefaults()
	}
	if err := flags.Parse(argv); err != nil {
		return 2
	}
	if flags.NArg() > 0 {
		fmt.Fprintf(os.Stderr, "[service] 不支持的位置参数：%v\n", flags.Args())
		return 2
	}
	if *showVersion {
		fmt.Printf("poca-host-svc %s\n", control.Version)
		return 0
	}
	if !*console {
		// The service is started by the SCM with a fixed command line. Refuse
		// debug overrides so nobody can move the token file, the protected
		// install root or the launch behaviour via the registry ImagePath.
		if *configPath != "" || *dataDir != "" || *installDir != "" || *simulate {
			fmt.Fprintln(os.Stderr, "[service] --config/--data-dir/--install-dir/--dry-run 只能与 --console 一起使用")
			return 2
		}
		return runServiceMode()
	}
	return runConsole(*configPath, *dataDir, *installDir, *simulate)
}

// runConsole runs the protocol server in the foreground. It never installs a
// service and never touches ProgramData unless the default config path was used
// and did not exist yet (the install script normally creates it, with an ACL).
func runConsole(configPath, dataDir, installDir string, simulate bool) int {
	logger := log.New(os.Stderr, "", log.LstdFlags)

	if configPath == "" {
		if dataDir != "" {
			configPath = filepath.Join(dataDir, "service.json")
		} else {
			configPath = config.DefaultPath()
		}
	}
	cfg, created, err := config.LoadOrCreate(configPath)
	if err != nil {
		fmt.Fprintf(os.Stderr, "[service] 无法加载/创建配置 %s：%v\n", configPath, err)
		return 1
	}
	if created {
		logger.Printf("[service] 已生成配置 %s（文件权限 0600；安装脚本会用 ProgramData ACL 加固）", configPath)
	}

	root := installDir
	if root == "" {
		executable, execErr := os.Executable()
		if execErr != nil {
			fmt.Fprintf(os.Stderr, "[service] 无法定位自身路径：%v\n", execErr)
			return 1
		}
		root = filepath.Dir(executable)
	}
	root, err = filepath.Abs(root)
	if err != nil {
		fmt.Fprintf(os.Stderr, "[service] 安装目录无效：%v\n", err)
		return 1
	}

	var launcher sunshine.Launcher = sunshine.NewSystemLauncher()
	if simulate {
		launcher = sunshine.NewSimulatedLauncher()
	}
	supervisor := sunshine.New(launcher)
	server, err := control.New(control.Options{
		Config:      cfg,
		Supervisor:  supervisor,
		InstallRoot: root,
		Logger:      logger,
	})
	if err != nil {
		fmt.Fprintf(os.Stderr, "[service] 控制端口配置失败：%v\n", err)
		return 1
	}
	if err := server.Start(); err != nil {
		fmt.Fprintf(os.Stderr, "[service] %v\n", err)
		return 1
	}

	mode := ""
	if simulate {
		mode = "（--dry-run：模拟 Sunshine 进程）"
	}
	logger.Printf("[service] PocaHostSvc v%s 控制台模式%s", control.Version, mode)
	logger.Printf("[service] 监听 %s（仅回环）", server.Addr())
	logger.Printf("[service] 受保护安装目录：%s", root)
	if !simulate {
		logger.Printf("[service] 提示：真实启动需要以 LocalSystem 运行；非 SYSTEM 时 start-sunshine 返回明确错误，status 与协议仍可自测")
	}

	signals := make(chan os.Signal, 1)
	signal.Notify(signals, os.Interrupt, syscall.SIGTERM)
	<-signals
	signal.Stop(signals)
	logger.Printf("[service] 收到退出信号，停止 Sunshine 并关闭控制端口")
	_ = server.Close()
	supervisor.Shutdown()
	return 0
}
