// OpenCode TG Bridge — быстрый нативный лаунчер (WinExe, без консольного окна).
// Напрямую проверяет Node.js, запускает скрытый процесс node installer/server.js,
// ждёт готовности локального TCP-порта 127.0.0.1 и сразу открывает окно Edge/Chrome (--app).
// Цепочка powershell.exe в основном сценарии не используется.
using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Windows.Forms;

internal static class OpenCodeTGSetup
{
    private const string Title = "OpenCode TG Bridge";
    private const uint CREATE_NO_WINDOW = 0x08000000;
    private const uint STARTF_USESHOWWINDOW = 0x00000001;
    private const uint WAIT_OBJECT_0 = 0x00000000;

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct STARTUPINFO
    {
        public int cb;
        public string lpReserved;
        public string lpDesktop;
        public string lpTitle;
        public int dwX;
        public int dwY;
        public int dwXSize;
        public int dwYSize;
        public int dwXCountChars;
        public int dwYCountChars;
        public int dwFillAttribute;
        public int dwFlags;
        public short wShowWindow;
        public short cbReserved2;
        public IntPtr lpReserved2;
        public IntPtr hStdInput;
        public IntPtr hStdOutput;
        public IntPtr hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PROCESS_INFORMATION
    {
        public IntPtr hProcess;
        public IntPtr hThread;
        public int dwProcessId;
        public int dwThreadId;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CreateProcess(
        string lpApplicationName,
        StringBuilder lpCommandLine,
        IntPtr lpProcessAttributes,
        IntPtr lpThreadAttributes,
        bool bInheritHandles,
        uint dwCreationFlags,
        IntPtr lpEnvironment,
        string lpCurrentDirectory,
        ref STARTUPINFO lpStartupInfo,
        out PROCESS_INFORMATION lpProcessInformation);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr hObject);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint WaitForSingleObject(IntPtr hHandle, uint dwMilliseconds);
    private static string _baseDir = "";
    private static string _dataDir = "";
    private static string _logFile = "";
    private static bool _noBrowser = false;

    [STAThread]
    private static int Main(string[] args)
    {
        bool forceWizard = false;
        bool uninstall = false;
        bool showVersion = false;
        foreach (string a in args)
        {
            if (a == "--no-browser") _noBrowser = true;
            else if (a == "--wizard") forceWizard = true;
            else if (a == "--uninstall") uninstall = true;
            else if (a == "--version") showVersion = true;
        }
        if (showVersion)
        {
            try { Console.WriteLine("OpenCode TG Bridge Setup Launcher 1.0.0"); } catch { }
            return 0;
        }

        try
        {
            _baseDir = AppDomain.CurrentDomain.BaseDirectory;
            _dataDir = GetDataDir();
            Directory.CreateDirectory(_dataDir);
            _logFile = Path.Combine(_dataDir, "launcher.log");
            Log("Запуск OpenCode TG Bridge (" + (uninstall ? "uninstall" : forceWizard ? "wizard" : "auto") + ") | base=" + _baseDir);

            string serverJs = Path.Combine(Path.Combine(_baseDir, "installer"), "server.js");
            if (!File.Exists(serverJs))
            {
                ShowError("Не найден installer\\server.js.\nРаспакуйте дистрибутив полностью и запустите OpenCode-TG-Bridge-Setup.exe из корня папки.");
                return 1;
            }

            string node = FindNode();
            if (node == null || !NodeVersionOk(node))
            {
                string reason = node == null
                    ? "Node.js не найден на этом компьютере."
                    : "Найден устаревший Node.js — требуется версия 20 или новее.";
                if (!EnsureNodeInstalled(reason))
                {
                    return 1;
                }
                node = FindNode();
                if (node == null || !NodeVersionOk(node))
                {
                    ShowError("Node.js установлен, но ещё не виден в системе.\nЗакройте это окно и запустите OpenCode TG Bridge ещё раз.");
                    return 1;
                }
            }
            Log("Node.js: " + node);

            string mode = uninstall ? "uninstall" : forceWizard ? "wizard" : (IsBridgeInstalled() ? "dashboard" : "wizard");
            string token = NewToken();
            int port = GetFreeTcpPort();
            string installerDir = Path.Combine(_baseDir, "installer");
            string serverOut = Path.Combine(_dataDir, "server.out.log");
            try { File.WriteAllText(serverOut, "", new UTF8Encoding(false)); } catch { }

            string serverArgs = Quote(serverJs) + " --port " + port.ToString() + " --token " + token + " --log-file " + Quote(serverOut);
            if (uninstall) serverArgs += " --uninstall";

            Log("Запуск сервера мастера: " + node + " " + serverArgs);
            int serverPid;
            IntPtr serverHandle;
            try
            {
                serverPid = StartDetachedProcess(node, serverArgs, installerDir, out serverHandle);
            }
            catch (Exception ex)
            {
                ShowError("Не удалось запустить локальный сервер мастера:\n" + ex.Message);
                return 1;
            }

            bool ready;
            try
            {
                ready = WaitForPort(port, serverHandle, 20000);
            }
            finally
            {
                if (serverHandle != IntPtr.Zero) CloseHandle(serverHandle);
            }
            if (!ready)
            {
                string tail = ReadTail(serverOut, 1200);
                ShowError("Локальный сервер мастера не запустился на порту " + port.ToString() + ".\n\n" + tail + "\n\nПроверьте логи: " + _dataDir);
                return 1;
            }

            string url = "http://127.0.0.1:" + port.ToString() + "/?t=" + token + "&mode=" + mode;
            WriteSession(port, token, url, mode, serverPid);
            Log("Сервер готов: http://127.0.0.1:" + port.ToString() + " (режим " + mode + ", PID " + serverPid + ")");

            if (_noBrowser)
            {
                try { Console.WriteLine("OPENCODE_TG_INSTALLER_READY " + url); } catch { }
                return 0;
            }

            OpenBrowser(url);
            return 0;
        }
        catch (Exception ex)
        {
            try { Log("ERROR: " + ex.ToString()); } catch { }
            ShowError("Не удалось запустить OpenCode TG Bridge:\n" + ex.Message);
            return 1;
        }
    }

    private static string GetDataDir()
    {
        string data = Environment.GetEnvironmentVariable("OC_TG_INSTALLER_DATA");
        if (!string.IsNullOrEmpty(data)) return Path.GetFullPath(data);
        string ocHome = Environment.GetEnvironmentVariable("OC_TG_HOME");
        if (!string.IsNullOrEmpty(ocHome)) return Path.Combine(Path.GetFullPath(ocHome), ".opencode-tg-installer");
        string local = Environment.GetEnvironmentVariable("LOCALAPPDATA");
        if (string.IsNullOrEmpty(local)) local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        return Path.Combine(Path.Combine(local, "OpenCodeTGBridge"), "installer");
    }

    private static string FindNode()
    {
        string overrideExe = Environment.GetEnvironmentVariable("OC_TG_NODE_EXE");
        if (!string.IsNullOrEmpty(overrideExe) && File.Exists(overrideExe)) return overrideExe;

        string pathVar = Environment.GetEnvironmentVariable("PATH") ?? "";
        foreach (string raw in pathVar.Split(';'))
        {
            string dir = raw.Trim().Trim('"');
            if (dir.Length == 0) continue;
            try
            {
                string candidate = Path.Combine(dir, "node.exe");
                if (File.Exists(candidate)) return candidate;
            }
            catch { }
        }

        string[] candidates = new string[]
        {
            CombineEnv("ProgramFiles", "nodejs\\node.exe"),
            CombineEnv("ProgramFiles(x86)", "nodejs\\node.exe"),
            CombineEnv("LOCALAPPDATA", "Programs\\nodejs\\node.exe"),
            CombineEnv("NVM_SYMLINK", "node.exe")
        };
        foreach (string candidate in candidates)
        {
            if (!string.IsNullOrEmpty(candidate) && File.Exists(candidate)) return candidate;
        }
        return null;
    }

    private static string CombineEnv(string envName, string relative)
    {
        string root = Environment.GetEnvironmentVariable(envName);
        if (string.IsNullOrEmpty(root)) return null;
        try { return Path.Combine(root, relative); } catch { return null; }
    }

    private static int GetNodeMajor(string nodeExe)
    {
        try
        {
            ProcessStartInfo psi = new ProcessStartInfo(nodeExe, "--version");
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            psi.WindowStyle = ProcessWindowStyle.Hidden;
            psi.RedirectStandardOutput = true;
            psi.RedirectStandardError = true;
            using (Process p = Process.Start(psi))
            {
                if (p == null) return 0;
                string output = p.StandardOutput.ReadToEnd();
                if (!p.WaitForExit(3000))
                {
                    try { p.Kill(); } catch { }
                    return 0;
                }
                output = output.Trim();
                int i = 0;
                if (i < output.Length && (output[i] == 'v' || output[i] == 'V')) i++;
                int start = i;
                while (i < output.Length && output[i] >= '0' && output[i] <= '9') i++;
                if (i == start) return 0;
                return int.Parse(output.Substring(start, i - start));
            }
        }
        catch
        {
            return 0;
        }
    }

    private static bool NodeVersionOk(string nodeExe)
    {
        return GetNodeMajor(nodeExe) >= 20;
    }

    private static bool EnsureNodeInstalled(string reason)
    {
        if (_noBrowser)
        {
            try { Console.Error.WriteLine(reason + " Установите Node.js LTS (https://nodejs.org/en/download)."); } catch { }
            return false;
        }
        DialogResult ans = MessageBox.Show(
            reason + "\n\nУстановить Node.js LTS автоматически через winget (OpenJS.NodeJS.LTS)?\nПосле установки лаунчер запустит мастер.",
            Title + " — требуется Node.js",
            MessageBoxButtons.YesNo,
            MessageBoxIcon.Question);
        if (ans != DialogResult.Yes) return false;

        string winget = FindWinget();
        if (winget == null)
        {
            ShowError("winget не найден. Установите Node.js LTS вручную:\nhttps://nodejs.org/en/download");
            return false;
        }
        try
        {
            Log("Установка Node.js LTS через winget: " + winget);
            ProcessStartInfo psi = new ProcessStartInfo(
                winget,
                "install --id OpenJS.NodeJS.LTS --exact --accept-package-agreements --accept-source-agreements --silent");
            psi.UseShellExecute = true;
            psi.WindowStyle = ProcessWindowStyle.Normal;
            using (Process p = Process.Start(psi))
            {
                if (p != null) p.WaitForExit();
            }
            Thread.Sleep(800);
            return true;
        }
        catch (Exception ex)
        {
            ShowError("Не удалось запустить winget:\n" + ex.Message);
            return false;
        }
    }

    private static string FindWinget()
    {
        string[] candidates = new string[]
        {
            CombineEnv("LOCALAPPDATA", "Microsoft\\WindowsApps\\winget.exe"),
            CombineEnv("ProgramFiles", "WindowsApps\\winget.exe")
        };
        foreach (string c in candidates)
        {
            if (!string.IsNullOrEmpty(c) && File.Exists(c)) return c;
        }
        string pathVar = Environment.GetEnvironmentVariable("PATH") ?? "";
        foreach (string raw in pathVar.Split(';'))
        {
            string dir = raw.Trim().Trim('"');
            if (dir.Length == 0) continue;
            try
            {
                string candidate = Path.Combine(dir, "winget.exe");
                if (File.Exists(candidate)) return candidate;
            }
            catch { }
        }
        return null;
    }

    private static bool IsBridgeInstalled()
    {
        try
        {
            string home = Environment.GetEnvironmentVariable("OC_TG_HOME");
            if (string.IsNullOrEmpty(home)) home = Environment.GetEnvironmentVariable("USERPROFILE");
            if (string.IsNullOrEmpty(home)) home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            string bridgeDir = Path.Combine(Path.Combine(Path.Combine(home, ".config"), "opencode"), "tg-bridge");
            if (!File.Exists(Path.Combine(Path.Combine(bridgeDir, "src"), "index.js"))) return false;
            string envFile = Path.Combine(bridgeDir, ".env");
            if (!File.Exists(envFile)) return false;
            string token = "";
            string userId = "";
            string accessKey = "";
            foreach (string raw in File.ReadAllLines(envFile))
            {
                int eq = raw.IndexOf('=');
                if (eq <= 0) continue;
                string key = raw.Substring(0, eq).Trim();
                string value = raw.Substring(eq + 1).Trim();
                if (value.Length >= 2 && ((value[0] == '"' && value[value.Length - 1] == '"') || (value[0] == '\'' && value[value.Length - 1] == '\'')))
                {
                    value = value.Substring(1, value.Length - 2);
                }
                if (key == "TELEGRAM_BOT_TOKEN") token = value;
                else if (key == "ALLOWED_USER_ID") userId = value;
                else if (key == "WEBAPP_ACCESS_KEY") accessKey = value;
            }
            if (token.Length < 20 || accessKey.Length < 16 || userId.Length == 0) return false;
            foreach (char c in userId)
            {
                if (c < '0' || c > '9') return false;
            }
            return true;
        }
        catch
        {
            return false;
        }
    }

    private static string NewToken()
    {
        byte[] bytes = new byte[18];
        using (RNGCryptoServiceProvider rng = new RNGCryptoServiceProvider())
        {
            rng.GetBytes(bytes);
        }
        return BitConverter.ToString(bytes).Replace("-", "").ToLowerInvariant();
    }

    private static int GetFreeTcpPort()
    {
        TcpListener listener = null;
        try
        {
            listener = new TcpListener(IPAddress.Loopback, 0);
            listener.Start();
            return ((IPEndPoint)listener.LocalEndpoint).Port;
        }
        finally
        {
            if (listener != null)
            {
                try { listener.Stop(); } catch { }
            }
        }
    }

    private static int StartDetachedProcess(string fileName, string arguments, string workingDirectory, out IntPtr processHandle)
    {
        STARTUPINFO si = new STARTUPINFO();
        si.cb = Marshal.SizeOf(typeof(STARTUPINFO));
        si.dwFlags = (int)STARTF_USESHOWWINDOW;
        si.wShowWindow = 0; // SW_HIDE
        PROCESS_INFORMATION pi;
        StringBuilder cmd = new StringBuilder();
        cmd.Append(Quote(fileName));
        if (!string.IsNullOrEmpty(arguments)) cmd.Append(' ').Append(arguments);
        bool ok = CreateProcess(
            fileName,
            cmd,
            IntPtr.Zero,
            IntPtr.Zero,
            false,
            CREATE_NO_WINDOW,
            IntPtr.Zero,
            workingDirectory,
            ref si,
            out pi);
        if (!ok)
        {
            int err = Marshal.GetLastWin32Error();
            throw new System.ComponentModel.Win32Exception(err);
        }
        if (pi.hThread != IntPtr.Zero) CloseHandle(pi.hThread);
        processHandle = pi.hProcess;
        return pi.dwProcessId;
    }

    private static bool WaitForPort(int port, IntPtr serverHandle, int timeoutMs)
    {
        Stopwatch sw = Stopwatch.StartNew();
        while (sw.ElapsedMilliseconds < timeoutMs)
        {
            try
            {
                if (serverHandle != IntPtr.Zero && WaitForSingleObject(serverHandle, 0) == WAIT_OBJECT_0) return false;
            }
            catch { }
            TcpClient client = null;
            try
            {
                client = new TcpClient();
                IAsyncResult ar = client.BeginConnect(IPAddress.Loopback, port, null, null);
                bool completed = ar.AsyncWaitHandle.WaitOne(120, false);
                if (completed)
                {
                    try
                    {
                        client.EndConnect(ar);
                        return true;
                    }
                    catch { }
                }
            }
            catch { }
            finally
            {
                if (client != null)
                {
                    try { client.Close(); } catch { }
                }
            }
            Thread.Sleep(15);
        }
        return false;
    }

    private static void WriteSession(int port, string token, string url, string mode, int pid)
    {
        StringBuilder sb = new StringBuilder();
        sb.Append("{\"port\":").Append(port.ToString());
        sb.Append(",\"mode\":\"").Append(JsonEscape(mode)).Append("\"");
        sb.Append(",\"pid\":").Append(pid.ToString());
        sb.Append(",\"token\":\"").Append(JsonEscape(token)).Append("\"");
        sb.Append(",\"url\":\"").Append(JsonEscape(url)).Append("\"");
        sb.Append(",\"startedAt\":\"").Append(DateTime.Now.ToString("o", System.Globalization.CultureInfo.InvariantCulture)).Append("\"}");
        string file = Path.Combine(_dataDir, "last-session.json");
        string tmp = file + ".tmp";
        File.WriteAllText(tmp, sb.ToString(), new UTF8Encoding(false));
        if (File.Exists(file)) File.Delete(file);
        File.Move(tmp, file);
    }

    private static string JsonEscape(string s)
    {
        if (s == null) return "";
        StringBuilder sb = new StringBuilder();
        foreach (char c in s)
        {
            if (c == '\\') sb.Append("\\\\");
            else if (c == '"') sb.Append("\\\"");
            else if (c == '\r') sb.Append("\\r");
            else if (c == '\n') sb.Append("\\n");
            else if (c == '\t') sb.Append("\\t");
            else if (c < 32) sb.Append("\\u").Append(((int)c).ToString("x4"));
            else sb.Append(c);
        }
        return sb.ToString();
    }

    private static string FindBrowser()
    {
        string[] roots = new string[]
        {
            Environment.GetEnvironmentVariable("ProgramFiles"),
            Environment.GetEnvironmentVariable("ProgramFiles(x86)"),
            Environment.GetEnvironmentVariable("LOCALAPPDATA")
        };
        string[] relative = new string[]
        {
            "Google\\Chrome\\Application\\chrome.exe",
            "Microsoft\\Edge\\Application\\msedge.exe"
        };
        foreach (string rel in relative)
        {
            foreach (string root in roots)
            {
                if (string.IsNullOrEmpty(root)) continue;
                try
                {
                    string candidate = Path.Combine(root, rel);
                    if (File.Exists(candidate)) return candidate;
                }
                catch { }
            }
        }
        return null;
    }

    private static void OpenBrowser(string url)
    {
        string profileDir = Path.Combine(_dataDir, "app-profile");
        try { Directory.CreateDirectory(profileDir); } catch { }
        int winW = 980;
        int winH = 720;
        int posX = 120;
        int posY = 80;
        try
        {
            System.Drawing.Rectangle area = Screen.PrimaryScreen.WorkingArea;
            posX = Math.Max(area.Left, area.Left + (int)Math.Floor((area.Width - winW) / 2.0));
            posY = Math.Max(area.Top, area.Top + (int)Math.Floor((area.Height - winH) / 2.0));
        }
        catch { }

        string browser = FindBrowser();
        if (browser != null)
        {
            string browserArgs =
                "--app=" + url +
                " --window-size=" + winW.ToString() + "," + winH.ToString() +
                " --window-position=" + posX.ToString() + "," + posY.ToString() +
                " --user-data-dir=" + Quote(profileDir) +
                " --no-first-run --no-default-browser-check --disable-features=Translate,msEdgeTranslate --disable-background-mode --disable-extensions";
            Log("Открываем окно приложения: " + browser + " --app=...");
            try
            {
                ProcessStartInfo psi = new ProcessStartInfo(browser, browserArgs);
                psi.UseShellExecute = true;
                psi.WorkingDirectory = _baseDir;
                Process.Start(psi);
                return;
            }
            catch (Exception ex)
            {
                Log("Не удалось запустить браузер в режиме --app: " + ex.Message + "; открываем URL по умолчанию");
            }
        }
        else
        {
            Log("Edge/Chrome не найден — открываем в браузере по умолчанию");
        }
        try
        {
            Process.Start(url);
        }
        catch (Exception ex)
        {
            ShowError("Не удалось открыть браузер:\n" + ex.Message);
        }
    }

    private static string Quote(string value)
    {
        if (value == null) return "\"\"";
        StringBuilder sb = new StringBuilder();
        sb.Append('"');
        int backslashes = 0;
        foreach (char c in value)
        {
            if (c == '\\')
            {
                backslashes++;
                sb.Append(c);
            }
            else if (c == '"')
            {
                sb.Append('\\', backslashes + 1);
                sb.Append('"');
                backslashes = 0;
            }
            else
            {
                backslashes = 0;
                sb.Append(c);
            }
        }
        if (backslashes > 0) sb.Append('\\', backslashes);
        sb.Append('"');
        return sb.ToString();
    }

    private static string ReadTail(string file, int maxChars)
    {
        try
        {
            if (!File.Exists(file)) return "";
            string text = File.ReadAllText(file);
            if (text.Length <= maxChars) return text.Trim();
            return text.Substring(text.Length - maxChars).Trim();
        }
        catch
        {
            return "";
        }
    }

    private static void Log(string message)
    {
        try
        {
            if (string.IsNullOrEmpty(_logFile)) return;
            string line = DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + " " + message + Environment.NewLine;
            File.AppendAllText(_logFile, line, new UTF8Encoding(false));
        }
        catch { }
    }

    private static void ShowError(string message)
    {
        try { Log("MESSAGE: " + message.Replace("\r", "").Replace("\n", " | ")); } catch { }
        if (_noBrowser)
        {
            try { Console.Error.WriteLine(message); } catch { }
            return;
        }
        try
        {
            MessageBox.Show(message, Title, MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
        catch { }
    }
}
