# 2027 跨年桌面摆件 · Windows 原生 WPF 真无边框透明悬浮版 (v3.0)
# 零浏览器标题栏 · 零白边 · 真像素级透明 · 任意拖拽 · 独立透明度与背景透度双调节 · 系统托盘后台常驻
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase, System.Windows.Forms, System.Drawing

Add-Type @"
using System;
using System.Runtime.InteropServices;
public class WpfNative {
    [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr hWnd, int nIndex);
    [DllImport("user32.dll")] public static extern int SetWindowLong(IntPtr hWnd, int nIndex, int dwNewLong);
    public const int GWL_EXSTYLE = -20;
    public const int WS_EX_TRANSPARENT = 0x00000020;
    public const int WS_EX_TOOLWINDOW = 0x00000080;
}
"@

$BaseDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$VbsPath = Join-Path $BaseDir '点我启动2027桌面摆件.vbs'
$ProfileDir = Join-Path $env:LOCALAPPDATA '2027DeskWidgetProfile'
if (-not (Test-Path $ProfileDir)) { New-Item -ItemType Directory -Path $ProfileDir -Force | Out-Null }
$CfgPath = Join-Path $ProfileDir 'wpf-settings.json'
$StartupLnk = Join-Path ([Environment]::GetFolderPath('Startup')) '2027跨年桌面摆件.lnk'
$DesktopLnk = Join-Path ([Environment]::GetFolderPath('Desktop')) '2027跨年桌面摆件.lnk'

# 单实例互斥锁
$createdNew = $false
$mutex = New-Object System.Threading.Mutex($true, 'Local\NewYear2027WpfDeskWidgetV3', [ref]$createdNew)
if (-not $createdNew) { exit 0 }

# 读取持久化配置
$wa = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
$script:cfg = [ordered]@{
    skin      = 'gold'
    opacity   = 96
    bgAlpha   = 78
    scale     = 100
    topmost   = $false
    clickThru = $false
    left      = [Math]::Max(20, $wa.Right - 404)
    top       = 24
    startTime = '09:00'
    offTime   = '18:00'
    memo      = ''
}
if (Test-Path $CfgPath) {
    try {
        $ld = Get-Content -Path $CfgPath -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($ld.skin -in @('gold','aurora','cyber')) { $script:cfg.skin = $ld.skin }
        if ($null -ne $ld.opacity -and [int]$ld.opacity -ge 30 -and [int]$ld.opacity -le 100) { $script:cfg.opacity = [int]$ld.opacity }
        if ($null -ne $ld.bgAlpha -and [int]$ld.bgAlpha -ge 15 -and [int]$ld.bgAlpha -le 98)  { $script:cfg.bgAlpha = [int]$ld.bgAlpha }
        if ($null -ne $ld.scale   -and [int]$ld.scale   -ge 80 -and [int]$ld.scale   -le 125) { $script:cfg.scale   = [int]$ld.scale }
        if ($null -ne $ld.topmost)   { $script:cfg.topmost   = [bool]$ld.topmost }
        if ($null -ne $ld.clickThru) { $script:cfg.clickThru = [bool]$ld.clickThru }
        if ($null -ne $ld.left) { $script:cfg.left = [Math]::Max(-120, [Math]::Min($wa.Right - 100, [double]$ld.left)) }
        if ($null -ne $ld.top)  { $script:cfg.top  = [Math]::Max(0, [Math]::Min($wa.Bottom - 100, [double]$ld.top)) }
        if ($ld.startTime -match '^\d{1,2}:\d{2}$') { $script:cfg.startTime = $ld.startTime }
        if ($ld.offTime   -match '^\d{1,2}:\d{2}$') { $script:cfg.offTime   = $ld.offTime }
        if ($null -ne $ld.memo) { $script:cfg.memo = [string]$ld.memo }
    } catch {}
}

function Save-Cfg {
    try { $script:cfg | ConvertTo-Json | Set-Content -Path $CfgPath -Encoding UTF8 } catch {}
}

# 纯原生 WPF 真无边框透明 XAML
[xml]$xaml = @"
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="2027 跨年桌面摆件"
        WindowStyle="None" AllowsTransparency="True" Background="Transparent"
        ResizeMode="NoResize" ShowInTaskbar="False"
        SizeToContent="WidthAndHeight" FontFamily="Microsoft YaHei UI, Segoe UI">
  <Window.Resources>
    <Style x:Key="PillBtn" TargetType="Button">
      <Setter Property="Background" Value="Transparent"/>
      <Setter Property="Foreground" Value="#B0F5EFE4"/>
      <Setter Property="BorderThickness" Value="0"/>
      <Setter Property="Padding" Value="9,3"/>
      <Setter Property="FontSize" Value="11"/>
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border x:Name="bd" Background="{TemplateBinding Background}" CornerRadius="11" Padding="{TemplateBinding Padding}">
              <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
            </Border>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style x:Key="IconBtn" TargetType="Button">
      <Setter Property="Width" Value="24"/>
      <Setter Property="Height" Value="24"/>
      <Setter Property="Background" Value="#18FFFFFF"/>
      <Setter Property="Foreground" Value="#D8F5EFE4"/>
      <Setter Property="BorderThickness" Value="0"/>
      <Setter Property="FontSize" Value="12"/>
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border x:Name="bd" Background="{TemplateBinding Background}" CornerRadius="12">
              <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True">
                <Setter TargetName="bd" Property="Background" Value="#36FFFFFF"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style x:Key="ActBtn" TargetType="Button">
      <Setter Property="Height" Value="34"/>
      <Setter Property="Foreground" Value="#F5EFE4"/>
      <Setter Property="FontSize" Value="12"/>
      <Setter Property="FontWeight" Value="SemiBold"/>
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border x:Name="bd" Background="{TemplateBinding Background}" BorderBrush="{TemplateBinding BorderBrush}" BorderThickness="{TemplateBinding BorderThickness}" CornerRadius="17" Padding="12,0">
              <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True">
                <Setter TargetName="bd" Property="Opacity" Value="0.88"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
  </Window.Resources>

  <Grid Margin="14" x:Name="RootGrid">
    <Grid.LayoutTransform>
      <ScaleTransform x:Name="RootScale" ScaleX="1" ScaleY="1"/>
    </Grid.LayoutTransform>

    <Border x:Name="OuterShell" Width="374" CornerRadius="24" BorderThickness="1.2" Padding="15,13,15,13">
      <Border.Effect>
        <DropShadowEffect BlurRadius="22" ShadowDepth="6" Opacity="0.48" Color="#000000"/>
      </Border.Effect>
      <Grid>
        <!-- 烟花粒子动画层（不挡点击） -->
        <Canvas x:Name="FxCanvas" IsHitTestVisible="False" ClipToBounds="True"/>

        <StackPanel>
          <!-- 顶部拖拽栏 + 皮肤 + 设置/隐身/退出 -->
          <Grid x:Name="DragHeader" Margin="0,0,0,10" Background="Transparent" Cursor="SizeAll">
            <Grid.ColumnDefinitions>
              <ColumnDefinition Width="Auto"/>
              <ColumnDefinition Width="*"/>
              <ColumnDefinition Width="Auto"/>
            </Grid.ColumnDefinitions>
            <TextBlock x:Name="BrandTxt" Text="✦ 2027 桌面摆件" FontSize="12" FontWeight="SemiBold" VerticalAlignment="Center"/>
            <Border Grid.Column="1" HorizontalAlignment="Right" Margin="0,0,6,0" Background="#38000000" CornerRadius="12" Padding="2">
              <StackPanel Orientation="Horizontal">
                <Button x:Name="SkinGold"   Style="{StaticResource PillBtn}" Content="黑金"/>
                <Button x:Name="SkinAurora" Style="{StaticResource PillBtn}" Content="极光"/>
                <Button x:Name="SkinCyber"  Style="{StaticResource PillBtn}" Content="赛博"/>
              </StackPanel>
            </Border>
            <StackPanel Grid.Column="2" Orientation="Horizontal">
              <Button x:Name="BtnGear" Style="{StaticResource IconBtn}" Content="⚙" ToolTip="展开透明度与参数设置" Margin="0,0,4,0"/>
              <Button x:Name="BtnHide" Style="{StaticResource IconBtn}" Content="—" ToolTip="隐藏到右下角托盘后台" Margin="0,0,4,0"/>
              <Button x:Name="BtnQuit" Style="{StaticResource IconBtn}" Content="×" ToolTip="退出桌面摆件"/>
            </StackPanel>
          </Grid>

          <!-- 内置折叠参数面板（点 ⚙ 展开，实时调透明度/背景透度/尺寸/置顶/上下班） -->
          <Border x:Name="SettingsPanel" Visibility="Collapsed" Margin="0,0,0,10" Padding="12,10" CornerRadius="14" Background="#46000000" BorderThickness="1">
            <StackPanel>
              <DockPanel Margin="0,0,0,2">
                <TextBlock Text="整体透明度" FontSize="11" Foreground="#CCF5EFE4"/>
                <TextBlock x:Name="TxtOpVal" Text="96%" FontSize="11" HorizontalAlignment="Right" FontWeight="SemiBold"/>
              </DockPanel>
              <Slider x:Name="SldOpacity" Minimum="30" Maximum="100" Value="96" IsSnapToTickEnabled="True" TickFrequency="1" Margin="0,0,0,6"/>

              <DockPanel Margin="0,0,0,2">
                <TextBlock Text="卡片背景浓度（调低更像透明玻璃）" FontSize="11" Foreground="#CCF5EFE4"/>
                <TextBlock x:Name="TxtBgVal" Text="78%" FontSize="11" HorizontalAlignment="Right" FontWeight="SemiBold"/>
              </DockPanel>
              <Slider x:Name="SldBgAlpha" Minimum="15" Maximum="98" Value="78" IsSnapToTickEnabled="True" TickFrequency="1" Margin="0,0,0,6"/>

              <DockPanel Margin="0,0,0,2">
                <TextBlock Text="摆件缩放尺寸" FontSize="11" Foreground="#CCF5EFE4"/>
                <TextBlock x:Name="TxtScVal" Text="100%" FontSize="11" HorizontalAlignment="Right" FontWeight="SemiBold"/>
              </DockPanel>
              <Slider x:Name="SldScale" Minimum="80" Maximum="125" Value="100" IsSnapToTickEnabled="True" TickFrequency="5" Margin="0,0,0,8"/>

              <Grid Margin="0,0,0,8">
                <Grid.ColumnDefinitions>
                  <ColumnDefinition Width="*"/>
                  <ColumnDefinition Width="*"/>
                </Grid.ColumnDefinitions>
                <StackPanel Orientation="Horizontal" VerticalAlignment="Center">
                  <TextBlock Text="上班 " FontSize="11" Foreground="#B0F5EFE4" VerticalAlignment="Center"/>
                  <TextBox x:Name="InpStart" Text="09:00" Width="48" FontSize="11" Background="#30FFFFFF" Foreground="#FFFFFF" BorderThickness="0" Padding="4,2" TextAlignment="Center"/>
                </StackPanel>
                <StackPanel Grid.Column="1" Orientation="Horizontal" HorizontalAlignment="Right" VerticalAlignment="Center">
                  <TextBlock Text="下班 " FontSize="11" Foreground="#B0F5EFE4" VerticalAlignment="Center"/>
                  <TextBox x:Name="InpOff" Text="18:00" Width="48" FontSize="11" Background="#30FFFFFF" Foreground="#FFFFFF" BorderThickness="0" Padding="4,2" TextAlignment="Center"/>
                </StackPanel>
              </Grid>

              <WrapPanel Margin="0,0,0,6">
                <CheckBox x:Name="ChkTop"     Content="窗口置顶" Foreground="#E8F5EFE4" FontSize="11" Margin="0,0,12,4"/>
                <CheckBox x:Name="ChkThru"    Content="鼠标穿透(托盘解锁)" Foreground="#E8F5EFE4" FontSize="11" Margin="0,0,12,4"/>
                <CheckBox x:Name="ChkStartup" Content="开机自启" Foreground="#E8F5EFE4" FontSize="11" Margin="0,0,0,4"/>
              </WrapPanel>

              <Grid>
                <Grid.ColumnDefinitions>
                  <ColumnDefinition Width="*"/>
                  <ColumnDefinition Width="8"/>
                  <ColumnDefinition Width="*"/>
                </Grid.ColumnDefinitions>
                <Button x:Name="BtnDockTR" Style="{StaticResource ActBtn}" Height="26" FontSize="11" Content="📍 复位右上角" Background="#28FFFFFF" BorderThickness="0"/>
                <Button x:Name="BtnDeskLnk" Grid.Column="2" Style="{StaticResource ActBtn}" Height="26" FontSize="11" Content="🖥 建桌面快捷方式" Background="#28FFFFFF" BorderThickness="0"/>
              </Grid>
            </StackPanel>
          </Border>

          <!-- 主内容区 -->
          <Border x:Name="InnerCard" CornerRadius="18" BorderThickness="1" Padding="15,14,15,12" Margin="0,0,0,10">
            <StackPanel>
              <TextBlock x:Name="TxtDate" Text="加载中…" FontSize="12" Foreground="#B2F5EFE4" HorizontalAlignment="Center" Margin="0,0,0,2"/>
              <StackPanel Orientation="Horizontal" HorizontalAlignment="Center" Margin="0,0,0,10">
                <TextBlock x:Name="TxtClockHM" Text="00:00" FontSize="54" FontWeight="Light" Foreground="#FFFFFF" LineHeight="56"/>
                <TextBlock x:Name="TxtClockS"  Text="00"    FontSize="20" FontWeight="Normal" VerticalAlignment="Bottom" Margin="5,0,0,8"/>
              </StackPanel>

              <!-- 2027 元旦倒计时 -->
              <Border CornerRadius="13" Background="#34000000" Padding="10,8,10,9" Margin="0,0,0,10">
                <StackPanel>
                  <TextBlock x:Name="TxtCdTitle" Text="距离 2027 年元旦（1月1日）" FontSize="11" Foreground="#B2F5EFE4" HorizontalAlignment="Center" Margin="0,0,0,5"/>
                  <UniformGrid Columns="4">
                    <StackPanel HorizontalAlignment="Center">
                      <TextBlock x:Name="CdD" Text="--" FontSize="24" FontWeight="SemiBold" HorizontalAlignment="Center"/>
                      <TextBlock Text="天" FontSize="10" Foreground="#98F5EFE4" HorizontalAlignment="Center"/>
                    </StackPanel>
                    <StackPanel HorizontalAlignment="Center">
                      <TextBlock x:Name="CdH" Text="--" FontSize="24" FontWeight="SemiBold" HorizontalAlignment="Center"/>
                      <TextBlock Text="时" FontSize="10" Foreground="#98F5EFE4" HorizontalAlignment="Center"/>
                    </StackPanel>
                    <StackPanel HorizontalAlignment="Center">
                      <TextBlock x:Name="CdM" Text="--" FontSize="24" FontWeight="SemiBold" HorizontalAlignment="Center"/>
                      <TextBlock Text="分" FontSize="10" Foreground="#98F5EFE4" HorizontalAlignment="Center"/>
                    </StackPanel>
                    <StackPanel HorizontalAlignment="Center">
                      <TextBlock x:Name="CdS" Text="--" FontSize="24" FontWeight="SemiBold" HorizontalAlignment="Center"/>
                      <TextBlock Text="秒" FontSize="10" Foreground="#98F5EFE4" HorizontalAlignment="Center"/>
                    </StackPanel>
                  </UniformGrid>
                </StackPanel>
              </Border>

              <!-- 今日下班倒计时 -->
              <Border CornerRadius="13" Background="#38000000" Padding="12,9,12,9" Margin="0,0,0,10">
                <StackPanel>
                  <DockPanel Margin="0,0,0,4">
                    <TextBlock Text="今日下班倒计时" FontSize="11" Foreground="#B2F5EFE4"/>
                    <TextBlock x:Name="TxtOffLabel" Text="下班 18:00" FontSize="11" HorizontalAlignment="Right" FontWeight="SemiBold"/>
                  </DockPanel>
                  <TextBlock x:Name="TxtOffLeft" Text="计算中…" FontSize="19" FontWeight="SemiBold" Foreground="#FFFFFF" Margin="0,0,0,7"/>
                  <Border Height="6" CornerRadius="3" Background="#22FFFFFF" ClipToBounds="True">
                    <Border x:Name="OffBar" HorizontalAlignment="Left" Width="0" CornerRadius="3"/>
                  </Border>
                  <DockPanel Margin="0,5,0,0">
                    <TextBlock x:Name="TxtStartLabel" Text="上班 09:00" FontSize="10" Foreground="#98F5EFE4"/>
                    <TextBlock x:Name="TxtOffPct" Text="0%" FontSize="10" Foreground="#B2F5EFE4" HorizontalAlignment="Right"/>
                  </DockPanel>
                </StackPanel>
              </Border>

              <!-- 备忘录 -->
              <DockPanel Margin="0,0,0,4">
                <TextBlock Text="📝 今日待办 / 摸鱼备忘" FontSize="11" Foreground="#B2F5EFE4"/>
                <TextBlock x:Name="TxtMemoState" Text="自动保存" FontSize="10" Foreground="#88F5EFE4" HorizontalAlignment="Right"/>
              </DockPanel>
              <Border CornerRadius="10" Background="#30000000" BorderBrush="#36FFFFFF" BorderThickness="1" Padding="8,5">
                <TextBox x:Name="TxtMemo" Height="42" AcceptsReturn="True" TextWrapping="Wrap" VerticalScrollBarVisibility="Auto"
                         Background="Transparent" Foreground="#F5EFE4" CaretBrush="#F3D68A" BorderThickness="0" FontSize="12"/>
              </Border>
            </StackPanel>
          </Border>

          <!-- 底部操作按钮 -->
          <Grid>
            <Grid.ColumnDefinitions>
              <ColumnDefinition Width="*"/>
              <ColumnDefinition Width="8"/>
              <ColumnDefinition Width="*"/>
            </Grid.ColumnDefinitions>
            <Button x:Name="BtnBoom"    Style="{StaticResource ActBtn}" Content="🎆 放一朵烟花" Background="#32000000" BorderThickness="1"/>
            <Button x:Name="BtnFortune" Grid.Column="2" Style="{StaticResource ActBtn}" Content="🧧 抽今日上上签" Foreground="#361E00" BorderThickness="0">
              <Button.Background>
                <LinearGradientBrush StartPoint="0,0" EndPoint="0,1">
                  <GradientStop Color="#F7DC94" Offset="0"/>
                  <GradientStop Color="#E6B35A" Offset="1"/>
                </LinearGradientBrush>
              </Button.Background>
            </Button>
          </Grid>

          <TextBlock Text="按住顶部可自由拖动 · 点 ⚙ 调透明度/透度 · 右下角托盘挂后台" FontSize="10" Foreground="#78F5EFE4" HorizontalAlignment="Center" Margin="0,7,0,0"/>
        </StackPanel>

        <!-- 今日上上签浮层 -->
        <Border x:Name="FortuneOverlay" Visibility="Collapsed" CornerRadius="18" Background="#EB2C0710" BorderBrush="#B8F3D68A" BorderThickness="1.2" Padding="20">
          <StackPanel VerticalAlignment="Center">
            <TextBlock Text="2027 · 今日开心签（仅供娱乐）" FontSize="11" Foreground="#CCF3D68A" HorizontalAlignment="Center" Margin="0,0,0,6"/>
            <TextBlock x:Name="FName" Text="带薪顺遂签" FontSize="22" FontWeight="Bold" Foreground="#FFE8A8" HorizontalAlignment="Center" Margin="0,0,0,12"/>
            <TextBlock x:Name="FPoem" Text="" FontSize="13" Foreground="#FFF2D6" TextWrapping="Wrap" TextAlignment="Center" LineHeight="22" Margin="0,0,0,12"/>
            <Border CornerRadius="10" Background="#38000000" Padding="10,7" Margin="0,0,0,16">
              <TextBlock x:Name="FYi" Text="" FontSize="12" Foreground="#E8F3D68A" TextWrapping="Wrap" TextAlignment="Center"/>
            </Border>
            <Button x:Name="BtnFClose" Style="{StaticResource ActBtn}" Width="120" Content="开心收下" Foreground="#361E00" BorderThickness="0">
              <Button.Background>
                <LinearGradientBrush StartPoint="0,0" EndPoint="0,1">
                  <GradientStop Color="#F7DC94" Offset="0"/>
                  <GradientStop Color="#E6B35A" Offset="1"/>
                </LinearGradientBrush>
              </Button.Background>
            </Button>
          </StackPanel>
        </Border>
      </Grid>
    </Border>
  </Grid>
</Window>
"@

$reader = New-Object System.Xml.XmlNodeReader($xaml)
$script:win = [Windows.Markup.XamlReader]::Load($reader)

# 收集全部命名控件到 $script:w
$script:w = @{}
foreach ($name in @(
    'RootScale','OuterShell','InnerCard','FxCanvas','DragHeader','BrandTxt',
    'SkinGold','SkinAurora','SkinCyber','BtnGear','BtnHide','BtnQuit',
    'SettingsPanel','TxtOpVal','SldOpacity','TxtBgVal','SldBgAlpha','TxtScVal','SldScale',
    'InpStart','InpOff','ChkTop','ChkThru','ChkStartup','BtnDockTR','BtnDeskLnk',
    'TxtDate','TxtClockHM','TxtClockS','TxtCdTitle','CdD','CdH','CdM','CdS',
    'TxtOffLabel','TxtOffLeft','OffBar','TxtStartLabel','TxtOffPct','TxtMemo','TxtMemoState',
    'BtnBoom','BtnFortune','FortuneOverlay','FName','FPoem','FYi','BtnFClose'
)) {
    $script:w[$name] = $script:win.FindName($name)
}

function HexColor([string]$hex, [byte]$alpha = 255) {
    $c = [System.Windows.Media.ColorConverter]::ConvertFromString($hex)
    return [System.Windows.Media.Color]::FromArgb($alpha, $c.R, $c.G, $c.B)
}

function Apply-Theme {
    $s = $script:cfg.skin
    $bgA = [byte][Math]::Round(([int]$script:cfg.bgAlpha) * 255 / 100)
    $cardA = [byte][Math]::Min(255, [Math]::Round($bgA * 0.72))

    if ($s -eq 'aurora') {
        $cBg1 = '#081B2F'; $cBg2 = '#0E2E4D'; $cAcc = '#72F2EB'; $cAcc2 = '#8FB4FF'; $cLine = '#6672F2EB'
    } elseif ($s -eq 'cyber') {
        $cBg1 = '#160926'; $cBg2 = '#2A0F44'; $cAcc = '#FF6FD8'; $cAcc2 = '#5BE9FF'; $cLine = '#70FF6FD8'
    } else {
        $cBg1 = '#0C0F24'; $cBg2 = '#191736'; $cAcc = '#F3D68A'; $cAcc2 = '#FF9A76'; $cLine = '#66F3D68A'
    }

    $outerBrush = New-Object System.Windows.Media.LinearGradientBrush(
        (HexColor $cBg2 $bgA), (HexColor $cBg1 $bgA), 90
    )
    $script:w['OuterShell'].Background = $outerBrush
    $script:w['OuterShell'].BorderBrush = New-Object System.Windows.Media.SolidColorBrush((HexColor $cLine 120))
    $script:w['InnerCard'].Background = New-Object System.Windows.Media.SolidColorBrush((HexColor $cBg1 $cardA))
    $script:w['InnerCard'].BorderBrush = New-Object System.Windows.Media.SolidColorBrush((HexColor $cAcc 58))
    $script:w['SettingsPanel'].BorderBrush = New-Object System.Windows.Media.SolidColorBrush((HexColor $cAcc 70))
    $script:w['BtnBoom'].BorderBrush = New-Object System.Windows.Media.SolidColorBrush((HexColor $cAcc 95))

    $accBrush = New-Object System.Windows.Media.SolidColorBrush((HexColor $cAcc 255))
    foreach ($k in @('BrandTxt','TxtClockS','CdD','CdH','CdM','CdS','TxtOffLabel','TxtOpVal','TxtBgVal','TxtScVal')) {
        $script:w[$k].Foreground = $accBrush
    }

    $barBrush = New-Object System.Windows.Media.LinearGradientBrush((HexColor $cAcc 255), (HexColor $cAcc2 255), 0)
    $script:w['OffBar'].Background = $barBrush

    foreach ($pair in @(@('gold','SkinGold'),@('aurora','SkinAurora'),@('cyber','SkinCyber'))) {
        $btn = $script:w[$pair[1]]
        if ($s -eq $pair[0]) {
            $btn.Background = New-Object System.Windows.Media.SolidColorBrush((HexColor '#FFFFFF' 42))
            $btn.Foreground = $accBrush
            $btn.FontWeight = 'SemiBold'
        } else {
            $btn.Background = [System.Windows.Media.Brushes]::Transparent
            $btn.Foreground = New-Object System.Windows.Media.SolidColorBrush((HexColor '#F5EFE4' 175))
            $btn.FontWeight = 'Normal'
        }
    }
}

function Apply-WindowProps {
    $script:win.Opacity = [Math]::Max(0.30, [Math]::Min(1.0, ([int]$script:cfg.opacity) / 100.0))
    $sc = [Math]::Max(0.80, [Math]::Min(1.25, ([int]$script:cfg.scale) / 100.0))
    $script:w['RootScale'].ScaleX = $sc
    $script:w['RootScale'].ScaleY = $sc
    $script:win.Topmost = [bool]$script:cfg.topmost

    $hwnd = (New-Object System.Windows.Interop.WindowInteropHelper($script:win)).Handle
    if ($hwnd -ne [IntPtr]::Zero) {
        $ex = [WpfNative]::GetWindowLong($hwnd, [WpfNative]::GWL_EXSTYLE)
        $ex = $ex -bor [WpfNative]::WS_EX_TOOLWINDOW
        if ($script:cfg.clickThru) { $ex = $ex -bor [WpfNative]::WS_EX_TRANSPARENT }
        else { $ex = $ex -band (-bnot [WpfNative]::WS_EX_TRANSPARENT) }
        [WpfNative]::SetWindowLong($hwnd, [WpfNative]::GWL_EXSTYLE, $ex) | Out-Null
    }
    if ($script:miTop)  { $script:miTop.Checked  = [bool]$script:cfg.topmost }
    if ($script:miThru) { $script:miThru.Checked = [bool]$script:cfg.clickThru }
}

function Create-Shortcut([string]$lnkPath) {
    $wsh = New-Object -ComObject WScript.Shell
    $sc = $wsh.CreateShortcut($lnkPath)
    $sc.TargetPath = 'wscript.exe'
    $sc.Arguments = "`"$VbsPath`""
    $sc.WorkingDirectory = $BaseDir
    $sc.Description = '2027 跨年桌面摆件（真无边框透明悬浮）'
    $sc.Save()
}

# 烟花粒子系统（轻量直接画在 WPF FxCanvas 上）
$script:sparks = New-Object System.Collections.ArrayList
$script:rand = New-Object System.Random
function Spawn-Burst([double]$cx, [double]$cy) {
    $colors = @('#FFE599','#FF9E7D','#72F2EB','#FF7CE2','#FFF4C2')
    $colHex = $colors[$script:rand.Next($colors.Count)]
    $c = [System.Windows.Media.ColorConverter]::ConvertFromString($colHex)
    for ($i = 0; $i -lt 26; $i++) {
        $ang = (2 * [Math]::PI * $i / 26.0) + ($script:rand.NextDouble() - 0.5) * 0.2
        $spd = 1.6 + $script:rand.NextDouble() * 3.4
        $el = New-Object System.Windows.Shapes.Ellipse
        $el.Width = 4.2; $el.Height = 4.2
        $el.Fill = New-Object System.Windows.Media.SolidColorBrush($c)
        [System.Windows.Controls.Canvas]::SetLeft($el, $cx)
        [System.Windows.Controls.Canvas]::SetTop($el, $cy)
        $script:w['FxCanvas'].Children.Add($el) | Out-Null
        $null = $script:sparks.Add([PSCustomObject]@{
            El = $el; X = $cx; Y = $cy; Vx = [Math]::Cos($ang) * $spd; Vy = [Math]::Sin($ang) * $spd - 0.8; Life = 1.0
        })
    }
    if (-not $script:fxTimer.IsEnabled) { $script:fxTimer.Start() }
}

$script:fxTimer = New-Object System.Windows.Threading.DispatcherTimer
$script:fxTimer.Interval = [TimeSpan]::FromMilliseconds(28)
$script:fxTimer.Add_Tick({
    for ($i = $script:sparks.Count - 1; $i -ge 0; $i--) {
        $p = $script:sparks[$i]
        $p.X += $p.Vx; $p.Y += $p.Vy
        $p.Vx *= 0.96; $p.Vy = $p.Vy * 0.96 + 0.11
        $p.Life -= 0.032
        if ($p.Life -le 0.02) {
            $script:w['FxCanvas'].Children.Remove($p.El)
            $script:sparks.RemoveAt($i)
        } else {
            $p.El.Opacity = $p.Life
            [System.Windows.Controls.Canvas]::SetLeft($p.El, $p.X)
            [System.Windows.Controls.Canvas]::SetTop($p.El, $p.Y)
        }
    }
    if ($script:sparks.Count -eq 0) { $script:fxTimer.Stop() }
})

# 实时时钟与倒计时
$script:targetDt = New-Object DateTime(2027, 1, 1, 0, 0, 0)
$script:weekArr = @('周日','周一','周二','周三','周四','周五','周六')
function Parse-HM([string]$s, [int]$fb) {
    if ($s -match '^(\d{1,2}):(\d{2})$') { return ([Math]::Min(23, [int]$Matches[1]) * 60 + [Math]::Min(59, [int]$Matches[2])) }
    return $fb
}

function Update-Clock {
    $now = Get-Date
    $script:w['TxtDate'].Text = "$($now.Year)年$($now.Month)月$($now.Day)日 · $($script:weekArr[[int]$now.DayOfWeek])"
    $script:w['TxtClockHM'].Text = $now.ToString('HH:mm')
    $script:w['TxtClockS'].Text  = $now.ToString('ss')

    $rem = $script:targetDt - $now
    if ($rem.TotalSeconds -le 0) {
        $script:w['TxtCdTitle'].Text = '🎉 2027 新年快乐，万事顺遂！'
        $script:w['CdD'].Text = '0'; $script:w['CdH'].Text = '00'; $script:w['CdM'].Text = '00'; $script:w['CdS'].Text = '00'
    } else {
        $script:w['CdD'].Text = [string][Math]::Floor($rem.TotalDays)
        $script:w['CdH'].Text = $rem.Hours.ToString('00')
        $script:w['CdM'].Text = $rem.Minutes.ToString('00')
        $script:w['CdS'].Text = $rem.Seconds.ToString('00')
    }

    $sMin = Parse-HM $script:cfg.startTime 540
    $oMin = Parse-HM $script:cfg.offTime 1080
    $script:w['TxtStartLabel'].Text = "上班 $($script:cfg.startTime)"
    $script:w['TxtOffLabel'].Text   = "下班 $($script:cfg.offTime)"

    $curSec = $now.Hour * 3600 + $now.Minute * 60 + $now.Second
    $sSec = $sMin * 60
    $oSec = if ($oMin -gt $sMin) { $oMin * 60 } else { ($oMin + 1440) * 60 }
    $adjCur = if ($curSec -lt $sSec -and $oMin -le $sMin) { $curSec + 86400 } else { $curSec }
    $total = [Math]::Max(60, $oSec - $sSec)
    $barMax = 286.0

    if ($adjCur -lt $sSec) {
        $lf = [TimeSpan]::FromSeconds($sSec - $adjCur)
        $script:w['TxtOffLeft'].Text = "距上班 $($lf.Hours.ToString('00')):$($lf.Minutes.ToString('00')):$($lf.Seconds.ToString('00'))"
        $script:w['OffBar'].Width = 0
        $script:w['TxtOffPct'].Text = '还没打卡'
    } elseif ($adjCur -ge $oSec) {
        $script:w['TxtOffLeft'].Text = '🎉 已到下班时间，快溜！'
        $script:w['OffBar'].Width = $barMax
        $script:w['TxtOffPct'].Text = '100%'
    } else {
        $lf = [TimeSpan]::FromSeconds($oSec - $adjCur)
        $pct = [Math]::Min(100.0, [Math]::Max(0.0, (($adjCur - $sSec) * 100.0 / $total)))
        $script:w['TxtOffLeft'].Text = "$($lf.Hours.ToString('00')) 时 $($lf.Minutes.ToString('00')) 分 $($lf.Seconds.ToString('00')) 秒"
        $script:w['OffBar'].Width = [Math]::Round($barMax * $pct / 100.0)
        $script:w['TxtOffPct'].Text = "已完成 $([Math]::Round($pct, 1))%"
    }
}

# 初始化控件值
$script:win.Left = [double]$script:cfg.left
$script:win.Top  = [double]$script:cfg.top
$script:w['SldOpacity'].Value = [int]$script:cfg.opacity
$script:w['TxtOpVal'].Text    = "$($script:cfg.opacity)%"
$script:w['SldBgAlpha'].Value = [int]$script:cfg.bgAlpha
$script:w['TxtBgVal'].Text    = "$($script:cfg.bgAlpha)%"
$script:w['SldScale'].Value   = [int]$script:cfg.scale
$script:w['TxtScVal'].Text    = "$($script:cfg.scale)%"
$script:w['InpStart'].Text    = $script:cfg.startTime
$script:w['InpOff'].Text      = $script:cfg.offTime
$script:w['ChkTop'].IsChecked     = [bool]$script:cfg.topmost
$script:w['ChkThru'].IsChecked    = [bool]$script:cfg.clickThru
$script:w['ChkStartup'].IsChecked = (Test-Path $StartupLnk)
$script:w['TxtMemo'].Text         = $script:cfg.memo

# 拖拽移动（按住顶部或卡片空白处直接拖，松手自动记忆坐标）
$script:w['DragHeader'].Add_MouseLeftButtonDown({
    if ($_.ButtonState -eq 'Pressed') {
        $script:win.DragMove()
        $script:cfg.left = [Math]::Round($script:win.Left)
        $script:cfg.top  = [Math]::Round($script:win.Top)
        Save-Cfg
    }
})
$script:w['InnerCard'].Add_MouseLeftButtonDown({
    if ($_.OriginalSource -is [System.Windows.Controls.TextBox]) { return }
    if ($_.ButtonState -eq 'Pressed') {
        $script:win.DragMove()
        $script:cfg.left = [Math]::Round($script:win.Left)
        $script:cfg.top  = [Math]::Round($script:win.Top)
        Save-Cfg
    }
})

# 皮肤切换
$script:w['SkinGold'].Add_Click({   $script:cfg.skin = 'gold';   Apply-Theme; Save-Cfg })
$script:w['SkinAurora'].Add_Click({ $script:cfg.skin = 'aurora'; Apply-Theme; Save-Cfg })
$script:w['SkinCyber'].Add_Click({  $script:cfg.skin = 'cyber';  Apply-Theme; Save-Cfg })

# ⚙ 展开/收起设置面板
$script:w['BtnGear'].Add_Click({
    $p = $script:w['SettingsPanel']
    $p.Visibility = if ($p.Visibility -eq 'Visible') { 'Collapsed' } else { 'Visible' }
})

# 滑块实时联动（零闭包问题，100% 即时生效）
$script:w['SldOpacity'].Add_ValueChanged({
    $v = [int][Math]::Round($this.Value)
    $script:cfg.opacity = $v
    $script:w['TxtOpVal'].Text = "$v%"
    Apply-WindowProps; Save-Cfg
})
$script:w['SldBgAlpha'].Add_ValueChanged({
    $v = [int][Math]::Round($this.Value)
    $script:cfg.bgAlpha = $v
    $script:w['TxtBgVal'].Text = "$v%"
    Apply-Theme; Save-Cfg
})
$script:w['SldScale'].Add_ValueChanged({
    $v = [int][Math]::Round($this.Value)
    $script:cfg.scale = $v
    $script:w['TxtScVal'].Text = "$v%"
    Apply-WindowProps; Save-Cfg
})

# 上下班时间与备忘实时保存
$script:w['InpStart'].Add_LostFocus({
    if ($this.Text -match '^\d{1,2}:\d{2}$') { $script:cfg.startTime = $this.Text; Save-Cfg; Update-Clock }
    else { $this.Text = $script:cfg.startTime }
})
$script:w['InpOff'].Add_LostFocus({
    if ($this.Text -match '^\d{1,2}:\d{2}$') { $script:cfg.offTime = $this.Text; Save-Cfg; Update-Clock }
    else { $this.Text = $script:cfg.offTime }
})
$script:w['TxtMemo'].Add_TextChanged({
    $script:cfg.memo = $this.Text
    $script:w['TxtMemoState'].Text = '已保存 ✓'
    Save-Cfg
})

# 开关联动
$script:w['ChkTop'].Add_Click({
    $script:cfg.topmost = [bool]$this.IsChecked
    Apply-WindowProps; Save-Cfg
})
$script:w['ChkThru'].Add_Click({
    $script:cfg.clickThru = [bool]$this.IsChecked
    Apply-WindowProps; Save-Cfg
    if ($script:cfg.clickThru) {
        $script:tray.ShowBalloonTip(2500, '2027 跨年桌面摆件', '已开启鼠标穿透锁定！如需恢复操作，右键右下角星星图标取消勾选即可。', [System.Windows.Forms.ToolTipIcon]::Info)
    }
})
$script:w['ChkStartup'].Add_Click({
    if ($this.IsChecked) { Create-Shortcut $StartupLnk; $script:miStartup.Checked = $true }
    else { if (Test-Path $StartupLnk) { Remove-Item $StartupLnk -Force }; $script:miStartup.Checked = $false }
})
$script:w['BtnDockTR'].Add_Click({
    $w2 = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
    $script:win.Left = [Math]::Max(20, $w2.Right - $script:win.ActualWidth - 10)
    $script:win.Top  = 18
    $script:cfg.left = [Math]::Round($script:win.Left); $script:cfg.top = [Math]::Round($script:win.Top)
    Save-Cfg
})
$script:w['BtnDeskLnk'].Add_Click({
    Create-Shortcut $DesktopLnk
    $script:tray.ShowBalloonTip(2200, '2027 跨年桌面摆件', '已在电脑桌面创建快捷方式！', [System.Windows.Forms.ToolTipIcon]::Info)
})

# 烟花与上上签
$script:fortunes = @(
    @{ n='带薪顺遂签'; p='晨会短到一句话，需求清楚不改啦；同事和气互相帮，下班铃响不拖沓。'; yi='宜：准时下班、喝杯热饮、奖励自己' },
    @{ n='效率翻倍签'; p='难题一秒找思路，文档顺手一遍过；今天状态稳得很，轻轻松松把活做。'; yi='宜：先攻一件小事、早点收工' },
    @{ n='暴富不加班签'; p='钱包悄悄鼓起来，加班名单没有你；副业灵感遍地开，存款数字节节高。'; yi='宜：记账攒钱、多夸夸自己' },
    @{ n='元气满满签'; p='早睡早起精神爽，一杯热茶暖到心；走路带风笑容甜，能量满格不内耗。'; yi='宜：起身伸个懒腰、看会儿窗外' },
    @{ n='心想事成签'; p='心中小目标明确，脚下每一步踏实；好运总会准时到，想做的事都能成。'; yi='宜：写下 2027 一个小目标' },
    @{ n='摸鱼平安签'; p='屏幕切得比风快，汇报说得头头是道；劳逸结合懂节奏，稳稳当当迎新年。'; yi='宜：喝水 500ml、放松肩颈' }
)
$script:w['BtnBoom'].Add_Click({
    Spawn-Burst (90 + $script:rand.Next(190)) (70 + $script:rand.Next(180))
})
$script:w['BtnFortune'].Add_Click({
    $f = $script:fortunes[$script:rand.Next($script:fortunes.Count)]
    $script:w['FName'].Text = $f.n
    $script:w['FPoem'].Text = $f.p
    $script:w['FYi'].Text   = $f.yi
    $script:w['FortuneOverlay'].Visibility = 'Visible'
    Spawn-Burst 180 120
})
$script:w['BtnFClose'].Add_Click({ $script:w['FortuneOverlay'].Visibility = 'Collapsed' })

# 托盘图标与右键菜单
function New-WidgetIcon {
    $bmp = New-Object System.Drawing.Bitmap(32, 32)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $bg = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 16, 19, 44))
    $pen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(255, 243, 214, 138), 2.2)
    $g.FillEllipse($bg, 2, 2, 28, 28); $g.DrawEllipse($pen, 2, 2, 28, 28)
    $sb = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 247, 220, 148))
    $pts = @(
        (New-Object System.Drawing.PointF(16,6)), (New-Object System.Drawing.PointF(19,13)),
        (New-Object System.Drawing.PointF(26,16)), (New-Object System.Drawing.PointF(19,19)),
        (New-Object System.Drawing.PointF(16,26)), (New-Object System.Drawing.PointF(13,19)),
        (New-Object System.Drawing.PointF(6,16)),  (New-Object System.Drawing.PointF(13,13))
    )
    $g.FillPolygon($sb, $pts)
    $g.Dispose(); $bg.Dispose(); $pen.Dispose(); $sb.Dispose()
    return [System.Drawing.Icon]::FromHandle($bmp.GetHicon())
}

$script:tray = New-Object System.Windows.Forms.NotifyIcon
$script:tray.Icon = New-WidgetIcon
$script:tray.Text = '2027 跨年桌面摆件（左键显隐 · 右键设置）'
$script:tray.Visible = $true

$menu = New-Object System.Windows.Forms.ContextMenuStrip
$script:miToggle  = New-Object System.Windows.Forms.ToolStripMenuItem('隐藏摆件到后台')
$script:miGear    = New-Object System.Windows.Forms.ToolStripMenuItem('展开 / 收起透明度设置')
$script:miTop     = New-Object System.Windows.Forms.ToolStripMenuItem('窗口置顶（浮在最前）')
$script:miTop.CheckOnClick = $true; $script:miTop.Checked = [bool]$script:cfg.topmost
$script:miThru    = New-Object System.Windows.Forms.ToolStripMenuItem('鼠标穿透（锁定防误点）')
$script:miThru.CheckOnClick = $true; $script:miThru.Checked = [bool]$script:cfg.clickThru
$script:miReset   = New-Object System.Windows.Forms.ToolStripMenuItem('复位到桌面右上角')
$script:miDesk    = New-Object System.Windows.Forms.ToolStripMenuItem('创建桌面快捷方式')
$script:miStartup = New-Object System.Windows.Forms.ToolStripMenuItem('开机自动启动')
$script:miStartup.CheckOnClick = $true; $script:miStartup.Checked = (Test-Path $StartupLnk)
$script:miExit    = New-Object System.Windows.Forms.ToolStripMenuItem('退出桌面摆件')

function Toggle-Vis {
    if ($script:win.Visibility -eq 'Visible') {
        $script:win.Hide()
        $script:miToggle.Text = '显示桌面摆件'
    } else {
        $script:win.Show()
        $script:win.Activate() | Out-Null
        $script:miToggle.Text = '隐藏摆件到后台'
    }
}

$script:w['BtnHide'].Add_Click({ Toggle-Vis })
$script:miToggle.Add_Click({ Toggle-Vis })
$script:miGear.Add_Click({
    if ($script:win.Visibility -ne 'Visible') { Toggle-Vis }
    $p = $script:w['SettingsPanel']
    $p.Visibility = if ($p.Visibility -eq 'Visible') { 'Collapsed' } else { 'Visible' }
})
$script:miTop.Add_Click({
    $script:cfg.topmost = [bool]$this.Checked
    $script:w['ChkTop'].IsChecked = $script:cfg.topmost
    Apply-WindowProps; Save-Cfg
})
$script:miThru.Add_Click({
    $script:cfg.clickThru = [bool]$this.Checked
    $script:w['ChkThru'].IsChecked = $script:cfg.clickThru
    Apply-WindowProps; Save-Cfg
})
$script:miReset.Add_Click({
    if ($script:win.Visibility -ne 'Visible') { Toggle-Vis }
    $w2 = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
    $script:win.Left = [Math]::Max(20, $w2.Right - $script:win.ActualWidth - 10)
    $script:win.Top  = 18
    $script:cfg.left = [Math]::Round($script:win.Left); $script:cfg.top = [Math]::Round($script:win.Top)
    Save-Cfg
})
$script:miDesk.Add_Click({
    Create-Shortcut $DesktopLnk
    $script:tray.ShowBalloonTip(2200, '2027 跨年桌面摆件', '已在电脑桌面创建快捷方式！', [System.Windows.Forms.ToolTipIcon]::Info)
})
$script:miStartup.Add_Click({
    if ($this.Checked) { Create-Shortcut $StartupLnk; $script:w['ChkStartup'].IsChecked = $true }
    else { if (Test-Path $StartupLnk) { Remove-Item $StartupLnk -Force }; $script:w['ChkStartup'].IsChecked = $false }
})

function Quit-All {
    $script:clockTimer.Stop(); $script:fxTimer.Stop()
    $script:cfg.left = [Math]::Round($script:win.Left); $script:cfg.top = [Math]::Round($script:win.Top)
    Save-Cfg
    $script:tray.Visible = $false; $script:tray.Dispose()
    $mutex.ReleaseMutex() | Out-Null; $mutex.Dispose()
    $script:win.Close()
}
$script:w['BtnQuit'].Add_Click({ Quit-All })
$script:miExit.Add_Click({ Quit-All })

$menu.Items.AddRange(@(
    $script:miToggle, $script:miGear,
    (New-Object System.Windows.Forms.ToolStripSeparator),
    $script:miTop, $script:miThru, $script:miReset,
    (New-Object System.Windows.Forms.ToolStripSeparator),
    $script:miDesk, $script:miStartup,
    (New-Object System.Windows.Forms.ToolStripSeparator),
    $script:miExit
))
$script:tray.ContextMenuStrip = $menu
$script:tray.Add_MouseClick({
    param($s, $e)
    if ($e.Button -eq [System.Windows.Forms.MouseButtons]::Left) { Toggle-Vis }
})

# 窗口初始化完成后套用透明、穿透与样式
$script:win.Add_SourceInitialized({
    Apply-Theme
    Apply-WindowProps
})

# 1 秒时钟定时器
$script:clockTimer = New-Object System.Windows.Threading.DispatcherTimer
$script:clockTimer.Interval = [TimeSpan]::FromSeconds(1)
$script:clockTimer.Add_Tick({ Update-Clock })
Update-Clock
$script:clockTimer.Start()

$script:tray.ShowBalloonTip(2600, '2027 跨年桌面摆件', '已切换纯原生无边框悬浮版！点卡片右上角 ⚙ 可实时调透明度与背景浓度。', [System.Windows.Forms.ToolTipIcon]::Info)
$null = $script:win.ShowDialog()
