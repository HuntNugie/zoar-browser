using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Threading;
using System.Windows;
using System.Windows.Media;
using System.Windows.Media.Imaging;

namespace ZoarSetup
{
    internal static class SetupArt
    {
        public static Stream Open(string name)
        {
            var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream(name);
            if (stream == null) throw new InvalidDataException("Missing Setup resource: " + name);
            return stream;
        }

        public static BitmapSource Image(Stream stream)
        {
            if (!stream.CanSeek)
            {
                using (var seekable = new MemoryStream())
                {
                    stream.CopyTo(seekable);
                    seekable.Position = 0;
                    return Image(seekable);
                }
            }
            var bitmap = BitmapFrame.Create(stream, BitmapCreateOptions.None, BitmapCacheOption.OnLoad);
            if (!bitmap.IsFrozen) bitmap.Freeze();
            return bitmap;
        }

        public static double Ease(double value)
        {
            double t = Math.Max(0, Math.Min(1, value));
            return t * t * t * (t * (t * 6 - 15) + 10);
        }

        public static Brush Color(string hex)
        {
            var brush = new SolidColorBrush((Color)ColorConverter.ConvertFromString(hex));
            brush.Freeze();
            return brush;
        }
    }

    // The worker owns the archive. Only frozen WPF bitmaps cross the thread boundary.
    internal sealed class AuroraFrames : IDisposable
    {
        private readonly Stream source;
        private readonly ZipArchive archive;
        private readonly Thread worker;
        private readonly Dictionary<int, BitmapSource> cache = new Dictionary<int, BitmapSource>();
        private readonly object gate = new object();
        private int wanted = -1;
        private bool closed;

        public int Count { get; private set; }
        public BitmapSource Poster { get; private set; }

        public AuroraFrames(bool dark, bool reducedMotion)
        {
            source = SetupArt.Open(dark ? "aurora-dark.zip" : "aurora-light.zip");
            archive = new ZipArchive(source, ZipArchiveMode.Read);
            Count = archive.Entries.Count;
            Poster = Load(0);
            if (!reducedMotion)
            {
                wanted = 0;
                worker = new Thread(Prefetch) { IsBackground = true, Name = "Liquid Aurora decode" };
                worker.Start();
            }
        }

        private BitmapSource Load(int index)
        {
            string name = index.ToString("D4", CultureInfo.InvariantCulture) + ".jpg";
            using (Stream frame = archive.GetEntry(name).Open())
            {
                return SetupArt.Image(frame);
            }
        }

        private int Distance(int index)
        {
            return (index - wanted + Count) % Count;
        }

        public bool Sample(int index, int following, out BitmapSource a, out BitmapSource b)
        {
            lock (gate)
            {
                if (wanted != index)
                {
                    wanted = index;
                    var old = new List<int>();
                    foreach (int key in cache.Keys)
                        if (Distance(key) > 8 && Distance(key) < Count - 2) old.Add(key);
                    foreach (int key in old) cache.Remove(key);
                    Monitor.Pulse(gate);
                }
                bool ready = cache.TryGetValue(index, out a);
                return cache.TryGetValue(following, out b) && ready;
            }
        }

        private void Prefetch()
        {
            while (true)
            {
                int next = -1;
                lock (gate)
                {
                    while (!closed && next < 0)
                    {
                        for (int offset = 0; wanted >= 0 && offset <= 8; ++offset)
                        {
                            int index = (wanted + offset) % Count;
                            if (!cache.ContainsKey(index)) { next = index; break; }
                        }
                        if (next < 0) Monitor.Wait(gate);
                    }
                    if (closed) return;
                }
                BitmapSource image;
                try { image = next == 0 ? Poster : Load(next); }
                catch (IOException) { return; }
                catch (NotSupportedException) { return; }
                lock (gate)
                    if (!closed && Distance(next) <= 8) cache[next] = image;
            }
        }

        public void Dispose()
        {
            lock (gate) { closed = true; Monitor.Pulse(gate); }
            if (worker != null) worker.Join();
            archive.Dispose();
            source.Dispose();
        }
    }

    internal sealed class AuroraSurface : FrameworkElement, IDisposable
    {
        private readonly AuroraFrames frames;
        private readonly BitmapSource logo;
        private readonly List<BitmapSource> rotation = new List<BitmapSource>();
        private readonly Brush veil, opening, plate, foreground;
        private readonly RadialGradientBrush halo;
        private readonly Stopwatch clock = new Stopwatch();
        private readonly bool reduced;
        private BitmapSource current, next;
        private double elapsed, cycles, blend, calm;
        private bool listening;

        public bool Intro { get; set; }
        public event Action IntroFinished;

        public AuroraSurface(bool dark, bool reduce, BitmapSource logo)
        {
            reduced = reduce;
            this.logo = logo;
            Intro = !reduced;
            calm = reduced ? 1 : 0;
            frames = new AuroraFrames(dark, reduced);
            current = frames.Poster;
            veil = SetupArt.Color(dark ? "#8A0C0919" : "#75FBF9FF");
            opening = SetupArt.Color(dark ? "#E0080613" : "#D9F5F0FC");
            plate = SetupArt.Color("#F0F9F6FF");
            foreground = SetupArt.Color(dark ? "#F9F6FF" : "#292039");
            halo = new RadialGradientBrush((Color)ColorConverter.ConvertFromString("#68EDC7FF"), Colors.Transparent);
            halo.Freeze();
            if (!reduced)
            {
                using (var stream = SetupArt.Open("logo-motion.zip"))
                using (var archive = new ZipArchive(stream))
                    foreach (var entry in archive.Entries)
                        using (var data = entry.Open()) rotation.Add(SetupArt.Image(data));
                IsVisibleChanged += (_, args) => SetRendering((bool)args.NewValue);
                SetRendering(IsVisible);
            }
        }

        private void SetRendering(bool enabled)
        {
            if (enabled == listening) return;
            listening = enabled;
            if (enabled)
            {
                clock.Start();
                elapsed = clock.Elapsed.TotalSeconds;
                CompositionTarget.Rendering += Render;
            }
            else CompositionTarget.Rendering -= Render;
        }

        private void Render(object sender, EventArgs args)
        {
            double t = clock.Elapsed.TotalSeconds;
            double dt = t - elapsed;
            if (dt < 1.0 / 95) return;
            elapsed = t;
            double goal = Intro ? SetupArt.Ease((t - 13.85) / 1.15) : 1;
            double previous = calm;
            calm += Math.Min(Math.Max(goal - calm, 0), dt / .65);
            double period = 11.5 + 12.5 * (calm + previous) * .5;
            cycles += dt / period;
            double sample = (cycles % 1) * frames.Count;
            int index = (int)sample;
            BitmapSource a, b;
            if (frames.Sample(index, (index + 1) % frames.Count, out a, out b))
            {
                current = a;
                next = b;
                blend = sample - index;
            }
            InvalidateVisual();
            if (Intro && t >= 15 && IntroFinished != null) IntroFinished();
        }

        protected override void OnRender(DrawingContext draw)
        {
            double width = ActualWidth, height = ActualHeight;
            if (width <= 0 || height <= 0) return;
            var bounds = new Rect(0, 0, width, height);
            draw.PushClip(new RectangleGeometry(bounds));
            double driftTime = cycles * 11.5;
            double zoom = reduced ? 1 : 1.05 + .025 * Math.Sin(driftTime * .42) * (1 - .55 * calm);
            double x = reduced ? 0 : 10 * Math.Sin(driftTime * .31) * (1 - .6 * calm);
            double y = reduced ? 0 : 7 * Math.Cos(driftTime * .27) * (1 - .6 * calm);
            var liquid = new Rect((1 - zoom) * width / 2 + x, (1 - zoom) * height / 2 + y,
                                  zoom * width, zoom * height);
            draw.DrawImage(current, liquid);
            if (next != null && blend > 1.0 / 256)
            {
                draw.PushOpacity(blend);
                draw.DrawImage(next, liquid);
                draw.Pop();
            }
            draw.PushOpacity(calm);
            draw.DrawRectangle(veil, null, bounds);
            draw.Pop();
            if (Intro) DrawIntro(draw, bounds);
            draw.Pop();
        }

        private void DrawIntro(DrawingContext draw, Rect bounds)
        {
            double t = elapsed, x = bounds.Width * .5, y = bounds.Height * .43;
            draw.PushOpacity(1 - SetupArt.Ease(t / 1.45));
            draw.DrawRectangle(opening, null, bounds);
            draw.Pop();
            double emerge = SetupArt.Ease((t - 7.15) / 1.65);
            double flat = SetupArt.Ease((t - 12.15) / 1.05);
            draw.PushOpacity(SetupArt.Ease((t - 3.6) / 3) * (1 - .32 * calm));
            draw.DrawEllipse(halo, null, new Point(x, y), 190, 156);
            draw.Pop();
            double size = (106 + 22 * emerge) * (1 - .36 * flat);
            double lift = (1 - emerge) * 20 + Math.Sin(Math.Max(0, t - 7.2) * 1.1) * 3 * (1 - flat);
            var box = new Rect(x - size / 2, y - size / 2 + lift, size, size);
            double sequence = Math.Max(0, Math.Min(1, (t - 7.15) / 5.85)) * (rotation.Count - 1);
            int index = (int)sequence;
            if (index >= 0 && emerge > 0 && flat < 1)
            {
                draw.PushOpacity(emerge * (1 - flat));
                draw.DrawImage(rotation[index], box);
                if (index + 1 < rotation.Count)
                {
                    draw.PushOpacity(sequence - index);
                    draw.DrawImage(rotation[index + 1], box);
                    draw.Pop();
                }
                draw.Pop();
            }
            draw.PushOpacity(flat);
            draw.DrawRoundedRectangle(plate, null, new Rect(x - 52, y - 52, 104, 104), 24, 24);
            draw.DrawImage(logo, new Rect(x - 40, y - 40, 80, 80));
            draw.Pop();
            var tagline = new FormattedText("Pure Focus.", CultureInfo.CurrentUICulture,
                FlowDirection.LeftToRight, new Typeface("Segoe UI"), 23, foreground,
                VisualTreeHelper.GetDpi(this).PixelsPerDip);
            draw.PushOpacity(SetupArt.Ease((t - 12.6) / .9) * (1 - SetupArt.Ease((t - 14.35) / .65)));
            draw.DrawText(tagline, new Point(x - tagline.Width / 2, y + 66));
            draw.Pop();
        }

        public void Dispose()
        {
            SetRendering(false);
            frames.Dispose();
        }
    }
}
