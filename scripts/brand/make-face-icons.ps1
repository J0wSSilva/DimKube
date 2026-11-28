<#
  M15-02: generates the "face only" variant of the mascot for 48 px or less, from the
  original art in docs/images/dimkube-mascote.png (the only source; nothing is downloaded).

  The variant is a round badge: the head of the mascot (with the headset and the top of the
  bandana) on a navy plate, cut by a circle. The lettering above the head and everything below the
  chest are left out, so at 16 to 48 px what is seen is the face, not a dense emblem. Only the
  pixels of the original are used; no logo, no text and no other picture enters the badge.

  Outputs (the sizes the bundle, the Windows tiles, the page and the sidebar use at 48 px or less):
    docs/images/dimkube-mascote-rosto.png   512 px, the source of the variant
    src/assets/mascot-face.png              256 px, the sidebar (36 px)
    public/favicon.png                      64 px, the tab icon (shown at 16 to 32 px)
    src-tauri/icons/32x32.png, Square30x30Logo.png, Square44x44Logo.png
    src-tauri/icons/icon.ico                16, 24, 32 and 48 px from the variant; 64 and 256 px
                                            kept from the full art (the frames already in the file)

  Run from the repository root:  pwsh scripts/brand/make-face-icons.ps1
  Then check the result by eye (the badge must show no lettering and no Kubernetes logo) and
  update the hashes in tests/branding.test.ts (they exist to force that check).
#>
param([string]$Root = (Resolve-Path "$PSScriptRoot/../..").Path)

Add-Type -AssemblyName System.Drawing
$references = [AppDomain]::CurrentDomain.GetAssemblies() |
  Where-Object { $_.GetName().Name -match '^System.(Drawing|Private.Windows)' -and $_.Location } |
  ForEach-Object { $_.Location } | Select-Object -Unique
Add-Type -ReferencedAssemblies $references -TypeDefinition @"
using System;
using System.Drawing;
using System.Drawing.Imaging;
public static class FaceBadge {
  // Source frame: the circle that holds the head, in pixels of the 1254 x 1254 original.
  const double CX = 625, CY = 630, R = 400;
  // The plate: --bg-ish navy of the headset, opaque.
  const int PR = 11, PG = 27, PB = 68;

  // The big lettering sits behind the top of the headset. Its two colours (a saturated blue and a
  // bright cyan outline) never occur in the fur, so above the eyes they are removed before drawing.
  static bool Lettering(byte r, byte g, byte b) {
    bool blue = b > r + 90 && b > g + 40;
    bool cyan = g > 150 && b > 150 && r < 90 && Math.Abs(g - b) < 70;
    return blue || cyan;
  }

  public static Bitmap Render(string originalPath, int size) {
    using (var original = new Bitmap(originalPath)) {
      var clean = new Bitmap(original.Width, original.Height, PixelFormat.Format32bppArgb);
      var rect = new Rectangle(0, 0, original.Width, original.Height);
      using (var g0 = Graphics.FromImage(clean)) g0.DrawImage(original, rect);
      var data = clean.LockBits(rect, ImageLockMode.ReadWrite, PixelFormat.Format32bppArgb);
      var bytes = new byte[data.Stride * data.Height];
      System.Runtime.InteropServices.Marshal.Copy(data.Scan0, bytes, 0, bytes.Length);
      for (int y = 0; y < Math.Min(480, data.Height); y++) {
        for (int x = 0; x < data.Width; x++) {
          int i = y * data.Stride + x * 4;
          if (bytes[i + 3] > 0 && Lettering(bytes[i + 2], bytes[i + 1], bytes[i])) {
            bytes[i + 3] = 0;
          }
        }
      }
      System.Runtime.InteropServices.Marshal.Copy(bytes, 0, data.Scan0, bytes.Length);
      clean.UnlockBits(data);

      int big = 1024;
      var badge = new Bitmap(big, big, PixelFormat.Format32bppArgb);
      using (var g = Graphics.FromImage(badge)) {
        g.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
        g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic;
        g.PixelOffsetMode = System.Drawing.Drawing2D.PixelOffsetMode.HighQuality;
        var circle = new System.Drawing.Drawing2D.GraphicsPath();
        circle.AddEllipse(0, 0, big, big);
        g.SetClip(circle);
        g.Clear(Color.Transparent);
        g.FillRectangle(new SolidBrush(Color.FromArgb(255, PR, PG, PB)), 0, 0, big, big);
        var dest = new Rectangle(0, 0, big, big);
        g.DrawImage(clean, dest, (float)(CX - R), (float)(CY - R), (float)(2 * R), (float)(2 * R), GraphicsUnit.Pixel);
      }
      clean.Dispose();
      if (size == big) return badge;
      var small = new Bitmap(size, size, PixelFormat.Format32bppArgb);
      using (var g = Graphics.FromImage(small)) {
        g.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
        g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic;
        g.PixelOffsetMode = System.Drawing.Drawing2D.PixelOffsetMode.HighQuality;
        g.CompositingQuality = System.Drawing.Drawing2D.CompositingQuality.HighQuality;
        g.DrawImage(badge, new Rectangle(0, 0, size, size), 0, 0, big, big, GraphicsUnit.Pixel);
      }
      badge.Dispose();
      return small;
    }
  }
}
"@

$original = Join-Path $Root "docs/images/dimkube-mascote.png"
if (-not (Test-Path $original)) { throw "Original not found: $original" }

function Save-Png([int]$size, [string]$relative) {
  $bmp = [FaceBadge]::Render($original, $size)
  $path = Join-Path $Root $relative
  $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
  Write-Host "$relative ($size px)"
}

Save-Png 512 "docs/images/dimkube-mascote-rosto.png"
Save-Png 256 "src/assets/mascot-face.png"
Save-Png 64 "public/favicon.png"
Save-Png 32 "src-tauri/icons/32x32.png"
Save-Png 30 "src-tauri/icons/Square30x30Logo.png"
Save-Png 44 "src-tauri/icons/Square44x44Logo.png"

# icon.ico: PNG frames. Small ones from the variant, the large ones copied from the file as it is.
$icoPath = Join-Path $Root "src-tauri/icons/icon.ico"
$old = [System.IO.File]::ReadAllBytes($icoPath)
$count = [BitConverter]::ToUInt16($old, 4)
$frames = @()
foreach ($size in 16, 24, 32, 48) {
  $bmp = [FaceBadge]::Render($original, $size)
  $ms = New-Object System.IO.MemoryStream
  $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
  $frames += , @($size, $ms.ToArray())
  $bmp.Dispose(); $ms.Dispose()
}
for ($i = 0; $i -lt $count; $i++) {
  $entry = 6 + $i * 16
  $w = if ($old[$entry] -eq 0) { 256 } else { [int]$old[$entry] }
  if ($w -le 48) { continue }
  $len = [BitConverter]::ToUInt32($old, $entry + 8)
  $off = [BitConverter]::ToUInt32($old, $entry + 12)
  $blob = New-Object byte[] $len
  [Array]::Copy($old, $off, $blob, 0, $len)
  $frames += , @($w, $blob)
}
$out = New-Object System.IO.MemoryStream
$bw = New-Object System.IO.BinaryWriter $out
$bw.Write([uint16]0); $bw.Write([uint16]1); $bw.Write([uint16]$frames.Count)
$offset = 6 + 16 * $frames.Count
foreach ($frame in $frames) {
  $size = $frame[0]; $blob = $frame[1]
  $bw.Write([byte]($(if ($size -ge 256) { 0 } else { $size })))
  $bw.Write([byte]($(if ($size -ge 256) { 0 } else { $size })))
  $bw.Write([byte]0); $bw.Write([byte]0)
  $bw.Write([uint16]1); $bw.Write([uint16]32)
  $bw.Write([uint32]$blob.Length); $bw.Write([uint32]$offset)
  $offset += $blob.Length
}
foreach ($frame in $frames) { $bw.Write([byte[]]$frame[1]) }
$bw.Flush()
[System.IO.File]::WriteAllBytes($icoPath, $out.ToArray())
Write-Host "src-tauri/icons/icon.ico ($($frames.Count) frames)"
