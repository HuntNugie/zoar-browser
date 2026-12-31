using System;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Automation.Peers;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using Microsoft.Win32;

namespace ZoarSetup
{
    internal static class Installer
    {
        internal static readonly string InstallPath = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "Programs", "Zoar Browser");

        [STAThread]
        private static int Main(string[] arguments)
        {
            if (arguments.Length != 0)
            {
                bool silent = false;
                bool desktopIcon = false;
                foreach (string argument in arguments)
                {
                    switch (argument.ToUpperInvariant())
                    {
                        case "/VERYSILENT": case "/SILENT": silent = true; break;
                        case "/TASKS=DESKTOPICON": desktopIcon = true; break;
                        case "/SUPPRESSMSGBOXES": case "/NORESTART": break;
                        default: return 2;
                    }
                }
                if (!silent) return 2;
                try { return Run(desktopIcon, IntPtr.Zero, null); }
                catch (Exception) { return 1; }
            }
            var app = new Application();
            return app.Run(new SetupWindow());
        }

        internal static int Run(bool desktopIcon, IntPtr progressWindow, string progressName)
        {
            string root = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            if (!Path.IsPathRooted(root) || root.StartsWith("\\\\", StringComparison.Ordinal))
                throw new IOException("Zoar Setup requires local application storage.");
            for (var dir = new DirectoryInfo(root); dir != null; dir = dir.Parent)
                if ((dir.Attributes & FileAttributes.ReparsePoint) != 0)
                    throw new IOException("Zoar Setup cannot use redirected application storage.");

            string temp = Path.Combine(root, "ZoarSetup-" + Guid.NewGuid().ToString("N"));
            string engine = Path.Combine(temp, "zoar-install-engine.exe");
            var security = new DirectorySecurity();
            security.SetAccessRuleProtection(true, false);
            var user = WindowsIdentity.GetCurrent().User;
            if (user == null || Directory.Exists(temp) || File.Exists(temp))
                throw new IOException("Zoar Setup could not establish private extraction storage.");
            security.SetOwner(user);
            security.AddAccessRule(new FileSystemAccessRule(user, FileSystemRights.FullControl,
                InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit,
                PropagationFlags.None, AccessControlType.Allow));
            Directory.CreateDirectory(temp, security);
            try
            {
                using (var payload = SetupArt.Open("zoar-install-engine.exe"))
                using (var file = new FileStream(engine, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                    payload.CopyTo(file);
                string args = "/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /SP- /GROUP=\"Zoar Browser\"";
                args += desktopIcon ? " /TASKS=desktopicon" : " /TASKS=\"\"";
                if (progressWindow != IntPtr.Zero)
                    args += " /zoarprogresswindow=" + progressWindow.ToInt64().ToString(CultureInfo.InvariantCulture)
                          + " /zoarprogressname=" + progressName;
                var start = new ProcessStartInfo(engine, args) { UseShellExecute = false, WorkingDirectory = temp };
                using (var process = Process.Start(start))
                {
                    process.WaitForExit();
                    return process.ExitCode;
                }
            }
            finally
            {
                // Only remove files created by this Setup process. Inno owns its own scratch space.
                File.Delete(engine);
                Directory.Delete(temp);
            }
        }
    }

    internal sealed class SetupWindow : Window
    {
        private readonly Grid layers = new Grid();
        private readonly Brush text, muted, card, accent, border;
        private readonly BitmapSource logo;
        private readonly AuroraSurface aurora;
        private readonly Border stage;
        private readonly bool contrast;
        private ProgressBar progress;
        private TextBlock progressText;
        private Button skipIntro;
        private HwndSource hwndSource;
        private uint progressMessage;
        private bool installing;
        private bool desktopIcon;
        private bool intro;

        [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern uint RegisterWindowMessage(string name);

        public SetupWindow()
        {
            Title = "Zoar Setup";
            Width = 680;
            Height = 555;
            MinWidth = 320;
            MinHeight = 350;
            MaxWidth = 920;
            MaxHeight = 760;
            WindowStartupLocation = WindowStartupLocation.CenterScreen;
            FontFamily = new FontFamily("Segoe UI");
            UseLayoutRounding = true;
            SnapsToDevicePixels = true;

            contrast = SystemParameters.HighContrast;
            bool dark = Equals(Registry.GetValue(
                @"HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize",
                "AppsUseLightTheme", 1), 0);
            text = contrast ? SystemColors.WindowTextBrush : SetupArt.Color(dark ? "#F7F2FF" : "#2B2238");
            muted = contrast ? SystemColors.WindowTextBrush : SetupArt.Color(dark ? "#E4D8F7" : "#4F4262");
            card = contrast ? SystemColors.WindowBrush : SetupArt.Color(dark ? "#EA211830" : "#F1FDF9FF");
            accent = contrast ? SystemColors.HighlightBrush : SetupArt.Color("#665096");
            border = contrast ? SystemColors.WindowTextBrush : SetupArt.Color(dark ? "#8DA99CD0" : "#C0A99CD0");
            Background = contrast ? SystemColors.WindowBrush : SetupArt.Color(dark ? "#161125" : "#F9F4FF");

            using (var resource = SetupArt.Open("hidden-path.png")) logo = SetupArt.Image(resource);
            Icon = logo;
            if (!contrast)
            {
                aurora = new AuroraSurface(dark, !SystemParameters.ClientAreaAnimation, logo);
                aurora.IsHitTestVisible = false;
                aurora.IntroFinished += Welcome;
                layers.Children.Add(aurora);
            }
            stage = new Border {
                HorizontalAlignment = HorizontalAlignment.Center,
                VerticalAlignment = VerticalAlignment.Center,
                Width = 440, MaxWidth = 640, Padding = new Thickness(28),
                BorderThickness = new Thickness(1), BorderBrush = border, CornerRadius = new CornerRadius(24),
                Background = card, Margin = new Thickness(20),
            };
            var scrolling = new ScrollViewer { Content = stage, VerticalScrollBarVisibility = ScrollBarVisibility.Auto };
            // The stage fits smaller work areas at high DPI while the artwork fills the window.
            scrolling.SizeChanged += (_, args) => stage.Width = Math.Min(440, Math.Max(240, args.NewSize.Width - 40));
            layers.Children.Add(scrolling);
            Content = layers;
            Closing += (_, args) => { if (installing) args.Cancel = true; };
            Closed += (_, args) => { if (aurora != null) aurora.Dispose(); };
            SourceInitialized += (_, args) => {
                hwndSource = (HwndSource)PresentationSource.FromVisual(this);
                hwndSource.AddHook(OnMessage);
            };
            PreviewKeyDown += (_, args) => {
                if (intro && (args.Key == Key.Escape || args.Key == Key.Space || args.Key == Key.Enter))
                {
                    args.Handled = true;
                    Welcome();
                }
            };
            if (aurora != null && aurora.Intro)
            {
                intro = true;
                skipIntro = ButtonFor("Skip intro", Welcome);
                skipIntro.HorizontalAlignment = HorizontalAlignment.Right;
                skipIntro.VerticalAlignment = VerticalAlignment.Bottom;
                skipIntro.Margin = new Thickness(0, 10, 16, 16);
                stage.Visibility = Visibility.Collapsed;
                layers.Children.Add(skipIntro);
                Loaded += (_, args) => { if (intro) skipIntro.Focus(); };
            }
            else Welcome();
        }

        private IntPtr OnMessage(IntPtr hwnd, int message, IntPtr current, IntPtr data, ref bool handled)
        {
            if (installing && progress != null && (uint)message == progressMessage)
            {
                long percent = current.ToInt64();
                if (percent >= 0 && percent <= 100)
                {
                    progress.IsIndeterminate = false;
                    progress.Value = percent;
                    progressText.Text = percent.ToString(CultureInfo.CurrentCulture) + "%";
                }
                handled = true;
            }
            return IntPtr.Zero;
        }

        private TextBlock Copy(string value, double size, Brush ink)
        {
            return new TextBlock { Text = value, FontSize = size, TextWrapping = TextWrapping.Wrap,
                Foreground = ink, Margin = new Thickness(0, 0, 0, 12) };
        }

        private Button ButtonFor(string title, Action click, bool primary = false)
        {
            var button = new Button {
                Content = title, FontSize = 14, MinHeight = 34, MinWidth = 84,
                Padding = new Thickness(14, 5, 14, 5), Margin = new Thickness(8, 0, 0, 0),
                Background = primary ? accent : card,
                Foreground = primary ? (contrast ? SystemColors.HighlightTextBrush : Brushes.White) : text,
                BorderBrush = border, IsDefault = primary,
            };
            button.Click += (_, args) => click();
            return button;
        }

        private StackPanel Page(string title, string description)
        {
            var stack = new StackPanel();
            var emblem = new Border {
                Width = 76, Height = 76, HorizontalAlignment = HorizontalAlignment.Left,
                CornerRadius = new CornerRadius(17), Margin = new Thickness(0, 0, 0, 12),
                Background = contrast ? SystemColors.WindowBrush : SetupArt.Color("#F9F6FF"),
                Child = new Image { Source = logo, Width = 61, Height = 61 },
            };
            stack.Children.Add(emblem);
            var heading = Copy(title, 27, text);
            heading.FontWeight = FontWeights.SemiBold;
            AutomationProperties.SetLiveSetting(heading, AutomationLiveSetting.Polite);
            stack.Children.Add(heading);
            stack.Children.Add(Copy(description, 15, muted));
            stage.Child = stack;
            Dispatcher.BeginInvoke(new Action(() => {
                var peer = UIElementAutomationPeer.CreatePeerForElement(heading);
                if (peer != null) peer.RaiseAutomationEvent(AutomationEvents.LiveRegionChanged);
            }));
            return stack;
        }

        private void Actions(StackPanel page, params Button[] buttons)
        {
            var row = new WrapPanel { HorizontalAlignment = HorizontalAlignment.Right, Margin = new Thickness(0, 12, 0, 0) };
            foreach (var button in buttons) row.Children.Add(button);
            page.Children.Add(row);
            foreach (var button in buttons)
                if (button.IsDefault)
                {
                    Dispatcher.BeginInvoke(new Action(() => { if (button.IsVisible) button.Focus(); }));
                    break;
                }
        }

        private void Welcome()
        {
            if (aurora != null) aurora.Intro = false;
            intro = false;
            if (skipIntro != null)
            {
                layers.Children.Remove(skipIntro);
                skipIntro = null;
            }
            stage.Visibility = Visibility.Visible;
            var page = Page("Welcome to Zoar", "Pure Focus.");
            Actions(page, ButtonFor("Exit", Close), ButtonFor("Continue", Options, true));
        }

        private void Options()
        {
            var page = Page("Installation Options", "Install Zoar Browser for your Windows account. Your browser profile stays separate from the application files.");
            page.Children.Add(Copy(Installer.InstallPath, 13, muted));
            page.Children.Add(Copy("Start Menu folder: Zoar Browser", 14, text));
            var desktop = new CheckBox {
                Content = "Create a desktop shortcut", IsChecked = desktopIcon, Foreground = text,
                Margin = new Thickness(0, 0, 0, 8), Padding = new Thickness(4),
            };
            page.Children.Add(desktop);
            Actions(page, ButtonFor("Back", Welcome), ButtonFor("Install", () => {
                desktopIcon = desktop.IsChecked == true;
                Install();
            }, true));
        }

        private async void Install()
        {
            if (installing) return;
            installing = true;
            var page = Page("Installing Zoar Browser", "Keep this window open while Setup applies the changes.");
            var activity = new Grid { Height = 74, Margin = new Thickness(0, 0, 0, 10) };
            SoftWave wave = null;
            if (!contrast)
            {
                wave = new SoftWave(SystemParameters.ClientAreaAnimation);
                activity.Children.Add(wave);
            }
            progress = new ProgressBar { Minimum = 0, Maximum = 100, Height = 12,
                IsIndeterminate = !contrast && SystemParameters.ClientAreaAnimation,
                Foreground = accent, Margin = new Thickness(10) };
            AutomationProperties.SetName(progress, "Installation progress");
            activity.Children.Add(progress);
            page.Children.Add(activity);
            progressText = Copy("Preparing installation…", 14, muted);
            page.Children.Add(progressText);
            string progressName = "Zoar.Setup.Progress" + Guid.NewGuid().ToString("N");
            progressMessage = RegisterWindowMessage(progressName);
            int status = 1;
            try
            {
                IntPtr handle = hwndSource.Handle;
                status = await Task.Run(() => Installer.Run(desktopIcon, handle, progressName));
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
            catch (System.ComponentModel.Win32Exception) { }
            finally
            {
                if (wave != null) wave.Dispose();
                installing = false;
                progressMessage = 0;
                progress = null;
                progressText = null;
            }
            if (status == 0) Complete();
            else
            {
                var failed = Page("Installation could not finish",
                    "Close any running Zoar Browser windows, then try again. Setup returned code " + status + ".");
                Actions(failed, ButtonFor("Exit", Close), ButtonFor("Back to options", Options, true));
            }
        }

        private void Complete()
        {
            var page = Page("Installation Complete", "Zoar Browser is ready. Find it in the Zoar Browser Start Menu folder.");
            Actions(page, ButtonFor("Finish", Close), ButtonFor("Launch Zoar", () => {
                try
                {
                    Process.Start(Path.Combine(Installer.InstallPath, "zoar-browser.exe"));
                    Close();
                }
                catch (System.ComponentModel.Win32Exception)
                {
                    MessageBox.Show(this, "Open Zoar Browser from the Start Menu.", "Zoar Setup");
                }
            }, true));
        }
    }

    internal sealed class SoftWave : FrameworkElement, IDisposable
    {
        private readonly Stopwatch clock = Stopwatch.StartNew();
        private readonly bool animate;
        private readonly Pen[] pens;

        public SoftWave(bool animate)
        {
            this.animate = animate;
            pens = new[] { new Pen(SetupArt.Color("#8A9470E0"), 2),
                new Pen(SetupArt.Color("#80C9A9FF"), 2), new Pen(SetupArt.Color("#70EB95CF"), 2) };
            foreach (var pen in pens) pen.Freeze();
            if (animate) CompositionTarget.Rendering += Render;
        }

        private void Render(object sender, EventArgs args) { InvalidateVisual(); }

        protected override void OnRender(DrawingContext draw)
        {
            double phase = animate ? clock.Elapsed.TotalSeconds * 1.36 : .8;
            for (int ribbon = 0; ribbon < pens.Length; ++ribbon)
            {
                var path = new StreamGeometry();
                using (var points = path.Open())
                {
                    double center = ActualHeight * (.44 + .12 * ribbon);
                    points.BeginFigure(new Point(0, center), false, false);
                    for (int i = 1; i <= 48; ++i)
                    {
                        double u = i / 48.0;
                        double y = center + Math.Sin(u * Math.PI) * (13 - 2 * ribbon)
                            * (.7 * Math.Sin((1.3 + .2 * ribbon) * u * Math.PI + phase + ribbon * 1.7)
                               + .3 * Math.Sin(u * 9 - phase * .6));
                        points.LineTo(new Point(u * ActualWidth, y), true, false);
                    }
                }
                draw.DrawGeometry(null, pens[ribbon], path);
            }
        }

        public void Dispose() { if (animate) CompositionTarget.Rendering -= Render; }
    }
}
