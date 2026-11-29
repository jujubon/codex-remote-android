$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase
$stateDir = Join-Path $env:LOCALAPPDATA 'CodexMobileRemote'
$keyPath = Join-Path $stateDir 'device-admin.dpapi'
if (!(Test-Path -LiteralPath $keyPath)) {
    [void][Windows.MessageBox]::Show('请先启动新版 Codex Remote Windows 配套服务。', '设备配对')
    exit 1
}
try {
    $secure = Get-Content -LiteralPath $keyPath | ConvertTo-SecureString
    $headers = @{ Authorization = ('Bearer ' + [Net.NetworkCredential]::new('', $secure).Password) }
} catch {
    [void][Windows.MessageBox]::Show('无法读取设备管理凭据。请用启动配套服务的 Windows 账号打开。', '设备配对')
    exit 1
}

function Invoke-DeviceAdmin([string]$Path, $Body) {
    $arguments = @{ Uri = ('http://127.0.0.1:18789' + $Path); Headers = $headers; TimeoutSec = 3; MaximumRedirection = 0 }
    if ($null -ne $Body) {
        $arguments.Method = 'Post'
        $arguments.Body = $Body | ConvertTo-Json -Depth 4 -Compress
        $arguments.ContentType = 'application/json; charset=utf-8'
    }
    try {
        Invoke-RestMethod @arguments
    } catch {
        $detail = $null
        if ($_.ErrorDetails.Message) {
            try { $detail = ($_.ErrorDetails.Message | ConvertFrom-Json).error } catch { }
        }
        if (!$detail) { $detail = '无法连接本机设备管理服务，请确认新版 Windows 配套服务正在运行。' }
        throw $detail
    }
}

[xml]$markup = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="Codex Remote · 设备配对" Width="790" Height="655" MinWidth="720" MinHeight="545"
        WindowStartupLocation="CenterScreen" Background="#F5F3F9"
        FontFamily="Microsoft YaHei UI" FontSize="14" Foreground="#222034">
    <Window.Resources>
        <Style TargetType="Button">
            <Setter Property="Padding" Value="12,7"/>
            <Setter Property="MinHeight" Value="36"/>
            <Setter Property="Margin" Value="0,0,8,0"/>
        </Style>
        <Style TargetType="CheckBox"><Setter Property="Margin" Value="0,4,0,4"/></Style>
    </Window.Resources>
    <DockPanel Margin="24">
        <StackPanel DockPanel.Dock="Top" Margin="0,0,0,16">
            <TextBlock FontSize="25" FontWeight="SemiBold" Text="设备管理"/>
            <TextBlock Foreground="#635F75" Margin="0,5,0,0" Text="通过一次性二维码配对手机和平板，为每台设备单独授权。"/>
        </StackPanel>
        <TextBlock x:Name="Status" DockPanel.Dock="Bottom" Margin="2,12,0,0" TextWrapping="Wrap" Foreground="#544086"/>
        <TabControl Background="White" Padding="10">
            <TabItem Header="扫码配对" Padding="14,7">
                <ScrollViewer VerticalScrollBarVisibility="Auto">
                    <StackPanel Margin="16">
                        <TextBlock Text="手机可访问的服务器地址" FontWeight="SemiBold" Margin="0,0,0,6"/>
                        <DockPanel Margin="0,0,0,12">
                            <Button x:Name="Generate" Content="生成二维码" DockPanel.Dock="Right" Margin="8,0,0,0"/>
                            <TextBox x:Name="Address" Padding="8,6" VerticalContentAlignment="Center"
                                     AutomationProperties.Name="手机可访问的服务器地址"/>
                        </DockPanel>
                        <TextBlock Foreground="#635F75" TextWrapping="Wrap" Text="异地连接填固定 HTTPS 域名，同一 Wi-Fi 可填配套服务显示的局域网地址。"/>
                        <Grid Margin="0,16,0,0">
                            <Grid.ColumnDefinitions><ColumnDefinition Width="250"/><ColumnDefinition Width="*"/></Grid.ColumnDefinitions>
                            <Border Width="230" Height="230" HorizontalAlignment="Left" Background="#F8F6FB"
                                    BorderBrush="#E1DCEB" BorderThickness="1" CornerRadius="14">
                                <Grid>
                                    <TextBlock x:Name="Placeholder" Text="二维码将在这里显示" HorizontalAlignment="Center"
                                               VerticalAlignment="Center" Foreground="#635F75"/>
                                    <Image x:Name="Qr" Stretch="Uniform" Width="218" Height="218"
                                           RenderOptions.BitmapScalingMode="NearestNeighbor" AutomationProperties.Name="配对二维码"/>
                                </Grid>
                            </Border>
                            <StackPanel Grid.Column="1" Margin="12,0,0,0">
                                <TextBlock x:Name="PairStage" Text="打开手机「连接设置 → 扫码配对」。"
                                           TextWrapping="Wrap" FontWeight="SemiBold"/>
                                <TextBlock x:Name="VerifyCode" FontSize="28" FontFamily="Consolas" Foreground="#4D3998"
                                           Margin="0,4,0,8"/>
                                <TextBlock Text="默认允许查看对话。可额外授予以下权限。" TextWrapping="Wrap" Foreground="#635F75"/>
                                <CheckBox x:Name="Chat" Content="聊天和管理对话"/>
                                <CheckBox x:Name="Approvals" Content="处理审批与提问"/>
                                <CheckBox x:Name="Files" Content="文件上传、下载和收件箱"/>
                                <CheckBox x:Name="Control" Content="电脑控制、剪贴板和投屏"/>
                                <StackPanel Orientation="Horizontal" Margin="0,12,0,0">
                                    <Button x:Name="Approve" Content="确认配对" IsEnabled="False"/>
                                    <Button x:Name="CancelInvite" Content="取消配对" IsEnabled="False"/>
                                </StackPanel>
                            </StackPanel>
                        </Grid>
                    </StackPanel>
                </ScrollViewer>
            </TabItem>
            <TabItem Header="已配对设备" Padding="14,7">
                <DockPanel Margin="16">
                    <StackPanel DockPanel.Dock="Bottom" Margin="0,12,0,0">
                        <GroupBox Header="所选设备的权限" Padding="8,4" Margin="0,0,0,12">
                            <WrapPanel x:Name="EditPermissions" IsEnabled="False">
                                <CheckBox x:Name="EditChat" Content="聊天" Padding="0,0,16,0"/>
                                <CheckBox x:Name="EditApprovals" Content="审批" Padding="0,0,16,0"/>
                                <CheckBox x:Name="EditFiles" Content="文件" Padding="0,0,16,0"/>
                                <CheckBox x:Name="EditControl" Content="电脑控制"/>
                            </WrapPanel>
                        </GroupBox>
                        <StackPanel Orientation="Horizontal">
                            <Button x:Name="Refresh" Content="刷新"/>
                            <Button x:Name="SavePermissions" Content="保存权限" IsEnabled="False"/>
                            <Button x:Name="Revoke" Content="撤销选中设备" IsEnabled="False"/>
                        </StackPanel>
                    </StackPanel>
                    <ListBox x:Name="Devices" DisplayMemberPath="Caption" AutomationProperties.Name="已配对设备"/>
                </DockPanel>
            </TabItem>
            <TabItem Header="操作日志" Padding="14,7">
                <DockPanel Margin="16">
                    <Button x:Name="RefreshAudit" DockPanel.Dock="Bottom" HorizontalAlignment="Left" Content="刷新" Margin="0,12,0,0"/>
                    <DataGrid x:Name="Audit" IsReadOnly="True" AutoGenerateColumns="False" CanUserAddRows="False">
                        <DataGrid.Columns>
                            <DataGridTextColumn Header="时间" Width="145" Binding="{Binding Time}"/>
                            <DataGridTextColumn Header="设备" Width="155" Binding="{Binding Device}"/>
                            <DataGridTextColumn Header="请求" Width="*" Binding="{Binding Action}"/>
                        </DataGrid.Columns>
                    </DataGrid>
                </DockPanel>
            </TabItem>
        </TabControl>
    </DockPanel>
</Window>
'@
$reader = New-Object Xml.XmlNodeReader($markup)
$window = [Windows.Markup.XamlReader]::Load($reader)
$ui = @{}
foreach ($name in @('Status','Generate','Address','Placeholder','Qr','PairStage','VerifyCode','Chat','Approvals',
        'Files','Control','Approve','CancelInvite','Refresh','Revoke','Devices','RefreshAudit','Audit',
        'EditPermissions','EditChat','EditApprovals','EditFiles','EditControl','SavePermissions')) {
    $ui[$name] = $window.FindName($name)
}
$labels = @{ chat = '聊天'; approvals = '审批'; files = '文件'; control = '电脑控制' }
$permissionControls = @{ chat = 'Chat'; approvals = 'Approvals'; files = 'Files'; control = 'Control' }
$script:inviteId = $null
$timer = New-Object Windows.Threading.DispatcherTimer
$timer.Interval = [TimeSpan]::FromSeconds(2)
$activePath = Join-Path $stateDir 'active-address.txt'
$knownAddressPath = Join-Path $stateDir 'device-pairing-address.txt'
if (Test-Path -LiteralPath $knownAddressPath) {
    $ui.Address.Text = Get-Content -LiteralPath $knownAddressPath -TotalCount 1
} elseif (Test-Path -LiteralPath $activePath) {
    $active = Get-Content -LiteralPath $activePath -TotalCount 1
    if ($active -and $active -ne '127.0.0.1') { $ui.Address.Text = "http://${active}:8787" }
}

function Reset-Invite([string]$Message) {
    $timer.Stop()
    $script:inviteId = $null
    $ui.Qr.Source = $null
    $ui.Placeholder.Text = '二维码将在这里显示'
    $ui.Placeholder.Visibility = 'Visible'
    $ui.VerifyCode.Text = ''
    $ui.PairStage.Text = $Message
    $ui.Approve.IsEnabled = $false
    $ui.CancelInvite.IsEnabled = $false
    $ui.Generate.IsEnabled = $true
    foreach ($controlName in $permissionControls.Values) { $ui[$controlName].IsChecked = $false }
}

function Update-Devices {
    try {
        $data = Invoke-DeviceAdmin '/devices'
        $ui.Devices.Items.Clear()
        foreach ($item in $data.devices) {
            $grants = @($item.permissions | ForEach-Object { $labels[$_] }) -join ' · '
            $caption = $item.label + '     ' + $(if ($grants) { $grants } else { '只读' })
            [void]$ui.Devices.Items.Add([pscustomobject]@{ Id = $item.id; Caption = $caption; Label = $item.label; Permissions = @($item.permissions) })
        }
        $ui.Audit.ItemsSource = @($data.audit | ForEach-Object {
            [pscustomobject]@{ Time = [DateTimeOffset]::FromUnixTimeMilliseconds($_.at).LocalDateTime.ToString('MM-dd HH:mm:ss')
                Device = $_.deviceLabel; Action = $_.action }
        })
        $ui.Status.Text = "已配对 $($ui.Devices.Items.Count) 台设备"
    } catch { $ui.Status.Text = $_.Exception.Message }
}

$ui.Generate.Add_Click({
    $ui.Generate.IsEnabled = $false
    try {
        $created = Invoke-DeviceAdmin '/invites' @{ serverUrl = $ui.Address.Text.Trim() }
        $script:inviteId = $created.id
        $bytes = [Convert]::FromBase64String(($created.qr -split ',', 2)[1])
        $stream = New-Object IO.MemoryStream(,$bytes)
        try {
            $bitmap = New-Object Windows.Media.Imaging.BitmapImage
            $bitmap.BeginInit()
            $bitmap.CacheOption = 'OnLoad'
            $bitmap.StreamSource = $stream
            $bitmap.EndInit()
            $bitmap.Freeze()
            $ui.Qr.Source = $bitmap
        } finally { $stream.Dispose() }
        $ui.Placeholder.Visibility = 'Collapsed'
        $ui.PairStage.Text = '等待手机扫码。二维码 5 分钟内有效。'
        $ui.Status.Text = ''
        $ui.CancelInvite.IsEnabled = $true
        $timer.Start()
    } catch {
        if ($script:inviteId) {
            try { [void](Invoke-DeviceAdmin "/invites/$script:inviteId" @{ approve = $false }) } catch { }
        }
        Reset-Invite '请重新生成二维码。'
        $ui.Status.Text = $_.Exception.Message
    }
})
$timer.Add_Tick({
    if (!$script:inviteId) { return }
    try {
        $state = Invoke-DeviceAdmin "/invites/$script:inviteId"
        if ($state.stage -eq 'pending') {
            $ui.PairStage.Text = "核对手机上的号码后，再批准 $($state.label) 的申请。"
            $ui.VerifyCode.Text = $state.confirmation
            $ui.Approve.IsEnabled = $true
            $ui.Qr.Source = $null
            $ui.Placeholder.Text = '等待确认'
            $ui.Placeholder.Visibility = 'Visible'
        } elseif ($state.stage -in @('expired','denied','approved')) {
            Reset-Invite '本次邀请已结束，可生成新二维码。'
        }
    } catch { $ui.Status.Text = $_.Exception.Message }
})
$ui.Approve.Add_Click({
    if (!$script:inviteId) { return }
    try {
        $permissions = @('chat','approvals','files','control' | Where-Object { $ui[$permissionControls[$_]].IsChecked })
        [void](Invoke-DeviceAdmin "/invites/$script:inviteId" @{ approve = $true; permissions = $permissions })
        Set-Content -LiteralPath $knownAddressPath -Value $ui.Address.Text.Trim() -Encoding UTF8
        Reset-Invite '配对成功。手机将自动连接。'
        Update-Devices
    } catch { $ui.Status.Text = $_.Exception.Message }
})
$ui.CancelInvite.Add_Click({
    if (!$script:inviteId) { return }
    try {
        [void](Invoke-DeviceAdmin "/invites/$script:inviteId" @{ approve = $false })
        Reset-Invite '已取消。'
    } catch { $ui.Status.Text = $_.Exception.Message }
})
$ui.Devices.Add_SelectionChanged({
    $item = $ui.Devices.SelectedItem
    $ui.Revoke.IsEnabled = $null -ne $item
    $ui.SavePermissions.IsEnabled = $null -ne $item
    $ui.EditPermissions.IsEnabled = $null -ne $item
    foreach ($grant in $permissionControls.Keys) {
        $ui[('Edit' + $permissionControls[$grant])].IsChecked = $item -and ($item.Permissions -contains $grant)
    }
})
$ui.SavePermissions.Add_Click({
    $item = $ui.Devices.SelectedItem
    if (!$item) { return }
    $permissions = @('chat','approvals','files','control' | Where-Object { $ui[('Edit' + $permissionControls[$_])].IsChecked })
    try {
        [void](Invoke-DeviceAdmin "/devices/$($item.Id)/permissions" @{ permissions = $permissions })
        Update-Devices
        $ui.Status.Text = "已更新 $($item.Label) 的权限。手机重连后生效。"
    } catch { $ui.Status.Text = $_.Exception.Message }
})
$ui.Revoke.Add_Click({
    $item = $ui.Devices.SelectedItem
    if (!$item) { return }
    $choice = [Windows.MessageBox]::Show($window, "撤销 $($item.Label) 后，这台设备需要重新配对。", '撤销设备', 'YesNo', 'Warning')
    if ($choice -ne 'Yes') { return }
    try {
        [void](Invoke-DeviceAdmin "/devices/$($item.Id)/revoke" @{})
        Update-Devices
    } catch { $ui.Status.Text = $_.Exception.Message }
})
$ui.Refresh.Add_Click({ Update-Devices })
$ui.RefreshAudit.Add_Click({ Update-Devices })
$window.Add_Closed({
    $timer.Stop()
    if ($script:inviteId) {
        try { [void](Invoke-DeviceAdmin "/invites/$script:inviteId" @{ approve = $false }) } catch { }
    }
})
Update-Devices
[void]$window.ShowDialog()
