# 小米 MI 5X 刷 postmarketOS 全流程手册（Phosh + 中文输入 + 长期在线服务器）

> 机型：Xiaomi Mi 5X（代号 **tiffany**，SoC **MSM8953**，屏幕 `qcom,mdss_dsi_ili7807_fhd_video` 1080×1920）
> 系统：postmarketOS v25.12（Alpine 3.23 底），内核 `6.17.7-msm8953`
> 结果：Phosh 图形界面 + fcitx5 拼音 + 屏幕键盘 + 中文界面可用 + 不休眠/WiFi 常连 + 电池 60–80% 区间控充 + 局域网 Web 面板
> 本文只写**实际验证过**的路径，凡是踩过的坑都写明"现象 → 根因 → 解法"，避免你在同一个地方再花两小时。

---

## 0. 先看结论：这台机器最终长什么样

| 项目 | 状态 |
|---|---|
| 引导 | 高通 PBL → **lk2nd 23.1**（刷在 boot 分区）→ extlinux → userdata 内的 `pmOS_boot` → `pmOS_root` |
| 桌面 | **Phosh**（Wayland），由 `tinydm` 拉起，不是默认的 Sxmo |
| 输入法 | fcitx5 + 拼音，`GTK_IM_MODULE=fcitx` 由 tinydm drop-in 注入 |
| 屏幕键盘 | `wvkbd-mobintl` 用户级 systemd 服务 + 桌面「键盘开关」 |
| 中英切换 | 桌面「中英切换」图标（`fcitx5-remote -n` 判断后 `-s`） |
| 休眠 | suspend/hibernate 全部 mask，`IdleAction=ignore`；仅屏幕休眠 |
| WiFi | `wifi.powersave=2`（关闭省电）、`autoconnect-retries=0`（无限重连）、MAC 固定 |
| 电池 | 无硬件阈值接口，改用 `input_current_limit=0` 停充，脚本 2 分钟巡检 |
| 服务 | nginx 主页 + dufs 文件服务 + 自建状态 JSON + 管理 API |

---

## 1. 需要准备什么

### 1.1 硬件

- 一台 Windows/Linux PC（本文用 Windows + `fastboot`）
- 质量好的数据线（刷机中途掉线是最常见的变砖原因）
- 已解锁 Bootloader 的小米账号（Mi 5X 需在 MIUI 申请解锁并等 72 小时）

### 1.2 文件（版本必须对，错一个就黑屏）

| 文件 | 版本要求 | 说明 |
|---|---|---|
| `lk2nd-msm8953.img` | **`msm8916-mainline/lk2nd` release 23.1** | 只有这个版本带 `ili7807_fhd_video` 面板支持 |
| postmarketOS 镜像 | **v25.12 / xiaomi-tiffany** | 含 `pmOS_boot`（vmlinuz + initramfs + dtbs + extlinux）与 `pmOS_root`（ext4） |
| `fastboot` | 任意较新版本 | 平台工具即可 |
| TWRP | 能启动即可（不必能挂载 pmOS 分区） | 只用来 `dd` 和改文件 |

> 官方 lk2nd "latest" 不一定等于 23.1。务必进 release 页面挑 **23.1**，这是本机验证过的版本；更高版本是否点亮 ili7807 面板未验证。

### 1.3 分区与标识（本机实测，供对照）

```
fastboot 序列号    409597ac0404
product            tiffany
userdata           0xd43779e00（52GB，pmOS 装在这里）
TWRP 视角：system=mmcblk0p24  boot=mmcblk0p21  userdata=mmcblk0p50
by-name 前缀        /dev/block/bootdevice/by-name/
pmOS_boot UUID     145b1988-47a7-4137-95f5-6a4d30c8c5b3
pmOS_root UUID     ee758f5c-2978-4c75-9696-b3ad841db596
```

---

## 2. 先搞懂引导链，能省掉一半的坑

```
高通 PBL
  └─ boot 分区：lk2nd（第二级引导，自带 fastboot、extlinux 解析、面板初始化）
       └─ 读 userdata 内 pmOS_boot 分区的 /extlinux/extlinux.conf
            └─ kernel /vmlinuz  +  initrd /initramfs  +  dtbs
                 └─ 挂载 pmOS_root（ext4，UUID 固定）→ systemd → tinydm → Phosh
```

三个直接推论：

1. **boot 分区只放 lk2nd**，换内核不需要动 boot，改 `extlinux.conf` 就行。
2. **`pmOS_boot` / `pmOS_root` 是 userdata 里的 GPT 子分区**，`by-name` 里没有它们，所以不能在 fastboot 里按名字刷，也不能在 TWRP 里 `mount`（见坑 #6）。
3. lk2nd 先初始化屏幕再交给内核，所以**面板能不能亮取决于 lk2nd 版本**，跟 pmOS 内核无关。

---

## 3. 刷机步骤

### 3.1 解锁 Bootloader

MIUI 内申请解锁 → 等 72 小时 → 官方工具解锁。解锁后开机第一屏会出现 unlocked 提示。

### 3.2 刷 lk2nd 到 boot

```bash
fastboot devices                    # 确认序列号
fastboot flash boot lk2nd-msm8953.img
fastboot reboot
```

重启后应看到 lk2nd 菜单：`Reboot / Continue / Recovery / Bootloader / EDL / Shutdown`，底部显示 `Panel qcom,mdss_dsi_ili7807_fhd_video`、`Bootloader MSM8953_DAISY1.0`。

**如果黑屏**：lk2nd 版本不对（坑 #1）。

### 3.3 从 lk2nd 进原生 fastboot（关键一步）

在 lk2nd 菜单里选 **Bootloader**，等它切到高通原生 fastboot（`fastboot devices` 仍在，但这次是 DAISY bootloader）。

> **不要用 lk2nd 自带的那层 fastboot 刷大镜像。** lk2nd 的 fastboot 对单次传输有上限，刷 2GB 的 rootfs 会直接 `data too large`，随后端口挂死，只能抠电池（坑 #2）。

### 3.4 写入 pmOS 引导分区与根文件系统

pmOS 的 `pmOS_boot` / `pmOS_root` 位于 userdata 内部，标准做法是让安装镜像/`pmbootstrap flasher` 处理分区表，再用 `dd` 写入：

```bash
# TWRP 下执行（先 adb push 到 /tmp）
adb push pmOS_boot.img /tmp/
adb push pmOS_root.img /tmp/

# 写入前先看清楚 userdata 的起止扇区，不要凭记忆
fdisk -l /dev/block/mmcblk0

dd if=/tmp/pmOS_boot.img of=<pmOS_boot 对应的块设备或 userdata 偏移> bs=4M
dd if=/tmp/pmOS_root.img of=<pmOS_root 对应的块设备或 userdata 偏移> bs=4M
sync
```

写完必须核对两件事，否则一定起不来：

```bash
blkid | grep -i pmos            # 应看到 pmOS_root 的 UUID = ee758f5c-...
cat /boot/extlinux/extlinux.conf  # 若在 TWRP 里改，注意路径是 pmOS_boot 里的 /extlinux/
```

> **TWRP 挂不上 pmOS 的 ext4 是正常的**（新 ext4 特性，`Invalid argument`，坑 #6）。要改 `extlinux.conf` 就把 pmOS_boot 分区 `dd` 出来、在 PC 上改完再 `dd` 回去，或者用 `debugfs`。

### 3.5 extlinux.conf 的"死亡缩进"

`pmOS_boot` 里的 `/extlinux/extlinux.conf` **必须用 Tab 缩进，并且必须有 `menu title` 行**：

```ini
timeout 1
default postmarketOS
menu title boot prev kernel

label postmarketOS
	kernel /vmlinuz
	fdtdir /
	initrd /initramfs
	append quiet loglevel=2 pmos_boot_uuid=145b1988-47a7-4137-95f5-6a4d30c8c5b3 pmos_root_uuid=ee758f5c-2978-4c75-9696-b3ad841db596 pmos_rootfsopts=defaults
```

`label` 下的四行**必须是一个 Tab**，用 4 个空格会得到：lk2nd 菜单空白、按 Continue 毫无反应、看起来像"死机"（坑 #3）。这是整个刷机过程中最容易复现也最容易被误判成硬件问题的一条。

### 3.6 首次启动与登录

- 首次开机 `pmOS` 会做首次配置（用户名、密码、SSH）。建议 **用户名 `user`、开 SSH**。
- 默认桌面是 **Sxmo（sway）**，不是 Phosh（坑 #5）。
- SSH：`ssh user@<手机IP>`。USB 网络共享时手机是 `172.16.42.1`、PC 是 `172.16.42.2`。

---

## 4. 从 Sxmo 换成 Phosh

**不要卸载 Sxmo 相关包。** 实测 `apk del postmarketos-ui-sxmo` 会连带删除 443 个包（含 phosh 依赖链的公共库），系统直接起不来（坑 #5）。

正确做法是**增量安装 + 切会话**：

```bash
apk add postmarketos-ui-phosh
tinydm-set-session -f -s /usr/share/wayland-sessions/phosh.desktop
systemctl restart tinydm
```

`-f` 是必须的，否则同名会话已存在时不生效。

---

## 5. 中文输入：fcitx5 打通全流程

这一块是本项目耗时最长的部分，四道关卡缺一不可。

### 5.1 装包

```bash
apk add fcitx5 fcitx5-chinese-addons fcitx5-configtool
```

### 5.2 让会话知道用 fcitx（坑 #7）

Phosh 会话启动时 `GTK_IM_MODULE` 是 `ibus`，光装 fcitx5 不会生效。用 tinydm 的 drop-in 强制注入：

`/etc/systemd/system/tinydm.service.d/10-ime.conf`

```ini
[Service]
Environment=GTK_IM_MODULE=fcitx
Environment=QT_IM_MODULE=fcitx
Environment=XMODIFIERS=@im=fcitx
Environment=SDL_IM_MODULE=fcitx
Environment=INPUT_METHOD=fcitx
```

```bash
systemctl daemon-reload && systemctl restart tinydm
# 验证：从 phosh 进程的 environ 里应该能 grep 到 fcitx
```

### 5.3 固定默认输入法（坑 #8）

fcitx5 退出时会把内存里的状态写回 `~/.config/fcitx5/profile`，所以"先改文件再重启"经常白改。两个要点：

1. 改之前先 `systemctl --user stop fcitx5`；
2. 用 user service 的 `ExecStartPre` 每次启动强制纠正：

`~/.config/systemd/user/fcitx5.service`

```ini
[Unit]
Description=fcitx5 input method

[Service]
Environment=WAYLAND_DISPLAY=wayland-0
Environment=DISPLAY=:0
Environment=XDG_RUNTIME_DIR=/run/user/10000
Environment=GTK_IM_MODULE=fcitx
Environment=QT_IM_MODULE=fcitx
Environment=XMODIFIERS=@im=fcitx
ExecStartPre=/bin/sh -c "sed -i 's/^DefaultIM=.*/DefaultIM=pinyin/' /home/user/.config/fcitx5/profile"
ExecStart=/usr/bin/fcitx5
Restart=always
RestartSec=3

[Install]
WantedBy=default.target
```

### 5.4 关掉默认双拼（坑 #9）

`~/.config/fcitx5/conf/pinyin.conf` 默认 `ShuangpinProfile=Ziranma`，会导致你打"nihao"出来一堆莫名其妙的字：

```ini
ShuangpinProfile=
ShowShuangpinMode=False
SpellEnabled=True
```

### 5.5 Firefox 必须走 XWayland（坑 #10）

Wayland 版 Firefox 在 pmOS 的 GTK3 构建里**不加载 im-fcitx5 模块**，进程内根本看不到 `im-fcitx5.so`，候选框永远不出来。改用 XWayland：

`/usr/local/bin/firefox-ime`

```sh
#!/bin/sh
export MOZ_ENABLE_WAYLAND=0
export MOZ_DISABLE_WAYLAND=1
export GDK_BACKEND=x11
export GTK_IM_MODULE=fcitx
export QT_IM_MODULE=fcitx
export XMODIFIERS=@im=fcitx
exec /usr/bin/firefox "$@"
```

再复制一份 desktop 文件到 `~/.local/share/applications/firefox.desktop`，把 `Exec=` 指过去。

验证方法：`grep -l im-fcitx5 /proc/$(pgrep firefox)/maps`，能命中说明模块真的加载了。

> **已知限制**：GTK4 应用（如部分新版 GNOME 程序）没有 `gtk-4.0` 下的 im module，仍然无法用 fcitx。这是打包缺失，不是配置问题。

---

## 6. 屏幕键盘（wvkbd）

pmOS 自带的 `stevia` 能自动弹收，但不支持拼音；`wvkbd` 支持，但**没有焦点感知**——所以"点输入框自动弹键盘"在现有组件下做不到，只能手动开关（坑 #12）。

`~/.config/systemd/user/wvkbd.service`

```ini
[Unit]
Description=wvkbd on-screen keyboard

[Service]
Environment=XDG_RUNTIME_DIR=/run/user/10000
Environment=WAYLAND_DISPLAY=wayland-0
ExecStart=/usr/bin/wvkbd-mobintl -L 300
Restart=always
RestartSec=20

[Install]
WantedBy=default.target
```

**不要加 `PartOf=graphical-session.target`**（坑 #13）：加了之后开机一小会儿就被连带 SIGTERM，表现为"键盘闪一下就没了"。

配套两个开关：

`/usr/local/bin/kb-toggle`（桌面图标「键盘开关」）

```sh
#!/bin/sh
export XDG_RUNTIME_DIR=/run/user/10000
export DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/10000/bus
if systemctl --user is-active --quiet wvkbd.service; then
  systemctl --user stop wvkbd.service
else
  systemctl --user start wvkbd.service
fi
```

`/usr/local/bin/ime-toggle`（桌面图标「中英切换」）

```sh
#!/bin/sh
export XDG_RUNTIME_DIR=/run/user/10000
export DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/10000/bus
cur=$(/usr/bin/fcitx5-remote -n 2>/dev/null)
if [ "$cur" = "pinyin" ]; then
  /usr/bin/fcitx5-remote -s keyboard-us
else
  /usr/bin/fcitx5-remote -s pinyin
fi
```

> 想在键盘上加一个"中英"按键？wvkbd 的键盘布局是**编译进二进制**的，必须重编译（机上装工具链约 10–15 分钟）。本项目选择不加，用桌面图标切换。

---

## 7. 改造成长期在线服务器

### 7.1 禁止休眠

```bash
systemctl mask sleep.target suspend.target hibernate.target hybrid-sleep.target
```

`/etc/systemd/logind.conf.d/10-server.conf`

```ini
[Login]
IdleAction=ignore
HandleLidSwitch=ignore
HandleLidSwitchExternalPower=ignore
HandleSuspendKey=ignore
HandleHibernateKey=ignore
```

屏幕休眠保留默认即可（用户可接受，且省电）。

### 7.2 WiFi 常连 + 关省电

`/etc/NetworkManager/conf.d/10-wifi-server.conf`

```ini
[connection]
wifi.powersave = 2

[device]
wifi.scan-rand-mac-address = no
```

连接级再补两条（用 `nmcli` 设）：

```bash
nmcli con mod "你的SSID" 802-11-wireless.powersave 2
nmcli con mod "你的SSID" connection.autoconnect-retries 0   # 0 = 无限重试
```

验证省电是否真的关掉：`iw dev wlan0 get power_save` 应为 `off`。

### 7.3 网络看门狗

`/usr/local/bin/net-watch`

```sh
#!/bin/sh
PATH=/usr/sbin:/usr/bin:/sbin:/bin
if ! ip route show | grep -q "^default"; then
  nmcli con up "你的SSID" >/dev/null 2>&1
fi
if ! pgrep -f "^/usr/bin/wvkbd-mobintl" >/dev/null 2>&1; then
  su -s /bin/sh user -c "export XDG_RUNTIME_DIR=/run/user/10000; export DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/10000/bus; systemctl --user start wvkbd" >/dev/null 2>&1
fi
```

`net-watch.timer`：`OnBootSec=3min`、`OnUnitActiveSec=5min`。

### 7.4 其它

```bash
# 时间同步
systemctl enable --now systemd-timesyncd

# 日志限容（8GB ROM 的机器很关键）
# /etc/systemd/journald.conf.d/10-size.conf
[Journal]
SystemMaxUse=200M
SystemMaxFileSize=50M
RuntimeMaxUse=32M
```

固定 IP 建议在路由器做 **MAC 绑定**，比在手机端配静态 IP 省事，也不会和 DHCP 打架。

---

## 8. 电池充放电区间控制

MSM8953 这套 mainline 内核**没有** `charge_control_end_threshold` 这类硬件阈值接口：

```bash
ls /sys/class/power_supply/qcom-battery/
ls /sys/class/power_supply/qcom-smbchg-usb/
# 都没有 charge_control_end_threshold
```

可行替代：**写 `input_current_limit = 0` 会真正停止充电**。实测状态从 `Charging` 变 `Discharging`、电流变负；写回 `500000` 立即恢复充电。注意回读值始终显示 500000（驱动会 clamp），所以**判断依据要用 `status`，不要用回读值**。

`/etc/batt-charge.conf`

```ini
HIGH=80
LOW=60
ORIG_MA=500000
```

`/usr/local/bin/batt-ctl`

```sh
#!/bin/sh
PATH=/usr/sbin:/usr/bin:/sbin:/bin
. /etc/batt-charge.conf
D=/sys/class/power_supply/qcom-smbchg-usb
B=/sys/class/power_supply/qcom-battery
[ -r "$D/input_current_limit" ] || exit 0
cap=$(cat $B/capacity 2>/dev/null)
st=$(cat $B/status 2>/dev/null)
[ -z "$cap" ] && exit 0
if [ "$cap" -ge "$HIGH" ]; then
  if [ "$st" = "Charging" ]; then
    echo 0 > $D/input_current_limit 2>/dev/null
    logger -t batt-ctl "cap=$cap >= $HIGH, charging suspended"
  fi
elif [ "$cap" -le "$LOW" ]; then
  if [ "$st" != "Charging" ]; then
    echo $ORIG_MA > $D/input_current_limit 2>/dev/null
    logger -t batt-ctl "cap=$cap <= $LOW, charging resumed"
  fi
fi
```

配 `batt-ctl.timer`（`OnBootSec=60`、`OnUnitActiveSec=2min`）。

长期插电时建议 `HIGH=60~70 / LOW=40` 更护电池；本项目用 80/60 兼顾"随时拔电出门也有电"。

---

## 9. 局域网 Web 面板

### 9.1 组件

| 组件 | 端口 | 说明 |
|---|---|---|
| nginx | 80 | 静态主页 + Basic Auth + 反代 API |
| dufs | 5000 | 文件浏览/上传/下载（Rust 单文件服务） |
| home-api | 8090 | 自建状态/备份/控制 API（Python） |

Cockpit 在 Alpine 3.23 里**没有包**，edge 源 index 也取不到，强行从 edge 装会引入不兼容依赖，放弃（坑 #20）。

### 9.2 主页状态 JSON

用 `homepage-status` 每 10 秒采集一次，写 `/srv/homepage/status.json`：CPU 占用（`/proc/stat` 两次采样差值）、内存占用（`MemTotal-MemAvailable`）、WiFi 实时收发（`/sys/class/net/wlan0/statistics/*_bytes` 差值）、温度、电量/充电状态、负载、磁盘。

页面前端每 10 秒 `fetch` 一次，纯静态 + 原生 JS，不引入任何框架（8GB 机器上省内存）。

### 9.3 防火墙（最容易被忽略的坑）

pmOS 默认 nftables 是 **policy drop**，只放行 22/3080/28471 等少数端口。表现非常迷惑：**手机本机 `curl 127.0.0.1` 通，局域网访问超时**。

`/etc/nftables.d/53_websvc.nft`

```nft
table inet filter {
	chain input {
		tcp dport 80 accept
		tcp dport 5000 accept
	}
}
```

（`/etc/nftables.nft` 里有 `include "/etc/nftables.d/*.nft"`，所以这个文件重启后自动生效。）

临时验证：

```bash
nft add rule inet filter input tcp dport 80 accept
```

---

## 10. 踩坑总表（按类别）

### 刷机 / 引导

| # | 现象 | 根因 | 解法 |
|---|---|---|---|
| 1 | 刷完 lk2nd 黑屏或花屏 | 版本不带 ili7807 面板 | 用 release **23.1** 的 `lk2nd-msm8953.img` |
| 2 | 刷 rootfs 报 `data too large`，之后 fastboot 无响应 | lk2nd 自带 fastboot 有传输上限 | lk2nd 菜单选 **Bootloader** 进原生 fastboot；卡死需长按电源 |
| 3 | lk2nd 菜单空白、按 Continue 无反应 | `extlinux.conf` 用空格缩进 / 缺 `menu title` | 改回 **Tab 缩进** 并补 `menu title` 行 |
| 4 | `fastboot boot boot_daisy.img` 报 dtb not found | 交叉机型 boot 镜像 dtb 不匹配 | 别用 daisy 的 boot 去 boot；按本机 dtb 走 pmOS |
| 5 | 系统起不来 / 大量依赖被删 | `apk del postmarketos-ui-sxmo` 连带删 443 个包 | **不要卸载**，改用 `apk add postmarketos-ui-phosh` + `tinydm-set-session` |
| 6 | TWRP 挂载 rootfs 报 `Invalid argument` | pmOS 新 ext4 特性 TWRP 不支持 | 用 `dd` 读写整段，或 `debugfs` |
| 24 | `sudo -S` 报错 | pmOS 的 sudo 是 doas shim，不支持 `-S` | 直接 `doas sh -c '...'` |
| 25 | `systemctl --user` 找不到会话 | 缺 `XDG_RUNTIME_DIR` / DBUS 地址 | 显式 `export XDG_RUNTIME_DIR=/run/user/10000` 等三个变量 |

### 输入法 / 键盘

| # | 现象 | 根因 | 解法 |
|---|---|---|---|
| 7 | 装了 fcitx5 仍不能输中文 | 会话 `GTK_IM_MODULE=ibus` | tinydm drop-in 注入 `fcitx` 环境变量 |
| 8 | 改完 `profile` 重启又变回英文 | fcitx5 退出时把内存状态写回文件 | 先停止 fcitx5 → 改文件 → 启动；并用 `ExecStartPre` 固化 |
| 9 | 打 `nihao` 出来奇怪的字 | 默认开自然码双拼 | `ShuangpinProfile=` 清空、`ShowShuangpinMode=False` |
| 10 | Firefox 地址栏敲不出中文 | Wayland 版不加载 `im-fcitx5.so` | 包装成 XWayland 启动（`GDK_BACKEND=x11`） |
| 11 | 部分新应用没有候选框 | GTK4 目录下没有 im module | 暂无解，属打包缺失 |
| 12 | 点输入框不自动弹键盘 | wvkbd 无焦点感知；stevia 不支持拼音 | 用手动开关（`kb-toggle`） |
| 13 | 键盘开机闪一下就消失 | `PartOf=graphical-session.target` 被连带杀掉 | 删掉 `PartOf`，`Restart=always` |
| 14 | 脚本里 `pkill -f` 把自己杀掉 | pattern 匹配到自己的 shell 命令行 | 用锚定 pattern（`^/usr/bin/xxx`）或 `pkill -x` |
| 15 | `pgrep -x wvkbd-mobintl` 永远返回 1 | busybox pgrep 的 `-x` 在这台机不可靠 | 用 `pgrep -f "^/usr/bin/wvkbd-mobintl"` |

### 服务器化

| # | 现象 | 根因 | 解法 |
|---|---|---|---|
| 16 | 找不到 `charge_control_end_threshold` | mainline 驱动无此接口 | 写 `input_current_limit=0` 停充 |
| 17 | 重启 NetworkManager 后 SSH 立即断 | usb0 网卡被一起 down 掉 | 涉及 NM 的操作改走 WiFi，或准备好重连脚本 |
| 18 | 重启后 1 分钟内 USB 网络不通 | usb0 枚举慢 | 等 60–120 秒，或直接用 WiFi |
| 19 | 端口在监听但局域网连不上 | nftables 默认 drop | 在 `/etc/nftables.d/` 放行端口 |
| 20 | `apk add cockpit` 报 no such package | Alpine 3.23 已移除 | 用 dufs + nginx + 自建 API |
| 21 | 装 netdata 后内存吃紧 | netdata 常驻约 90MB，且采样占 CPU | 不装或装完即卸（本项目最终卸载） |

---

## 11. 故障速查

```bash
# 屏幕黑但能 SSH：先看会话
systemctl status tinydm; journalctl -u tinydm -n 50 --no-pager

# 键盘不出来
ps w | grep wvkbd; systemctl --user status wvkbd

# 输入法不生效
echo $GTK_IM_MODULE                     # 会话内
ps eww $(pgrep -f phosh) | tr ' ' '\n' | grep IM_MODULE
fcitx5-remote -n                        # 当前输入法名

# 网络
ip route; iw dev wlan0 get power_save; nmcli -t -f NAME,STATE con show

# 电池
cat /sys/class/power_supply/qcom-battery/{capacity,status,current_now}
cat /sys/class/power_supply/qcom-smbchg-usb/input_current_limit

# 端口
netstat -ltnp | grep -E ':(80|5000|8090)'
nft list chain inet filter input
```

---

## 12. 已知限制（别浪费时间的地方）

1. **GTK4 应用无法用 fcitx**（缺 im module）。
2. **"聚焦自动弹键盘"做不到**（wvkbd 无焦点感知）。
3. **wvkbd 加自定义键需重编译**（键位编译进二进制）。
4. **无硬件充电阈值**，只能软件模拟（会短暂放电/充电）。
5. **TWRP 挂不上 pmOS rootfs**，改文件请走 `dd`/`debugfs`。
6. **lk2nd 自带 fastboot 不能刷大镜像**，必须切原生。

---

## 13. 附录：配置文件

`configs/` 目录收录了本机实际生效的配置，可直接对照修改：

```
configs/
├── extlinux.conf                     # 启动项（Tab 缩进！）
├── tinydm-10-ime.conf                # 会话语义注入 fcitx
├── fcitx5.service                    # 用户级输入法服务（含 ExecStartPre）
├── fcitx5-profile                    # DefaultIM=pinyin
├── wvkbd.service                     # 屏幕键盘
├── kb-toggle / ime-toggle            # 桌面开关脚本
├── batt-ctl + batt-charge.conf       # 电池区间
├── batt-ctl.timer
├── net-watch + net-watch.timer       # 网络/键盘看门狗
├── logind-10-server.conf             # 不休眠
├── nm-10-wifi-server.conf            # 关省电
├── journald-10-size.conf             # 日志限容
├── homepage-status + timers          # 状态采集
├── nginx-default.conf                # 站点 + Basic Auth + API 反代
└── 53_websvc.nft                     # 防火墙放行
```

`tools/dev.py` 是一个 SSH + doas 的远程执行小工具，批量改配置时很省事：

```bash
set PHONE_HOST=192.168.1.48
python tools/dev.py root "systemctl status tinydm"
```

---

## 14. 参考

- lk2nd：<https://github.com/msm8916-mainline/lk2nd>
- postmarketOS 设备页：<https://wiki.postmarketos.org/wiki/Xiaomi_Mi_5X_(xiaomi-tiffany)>
- pmOS 主线的 msm8953 端口：<https://gitlab.com/postmarketOS/pmaports>
- fcitx5：<https://fcitx-im.org/wiki/Fcitx_5>
- wvkbd：<https://github.com/jjsullivan5196/wvkbd>

---

**免责声明**：刷机会清空数据、可能变砖。文中命令按本机（Mi 5X / pmOS v25.12 / 内核 6.17.7-msm8953）验证，其它批次或其它 pmOS 版本请以 `blkid`、`fdisk -l` 的实际输出为准，不要照抄偏移与 UUID。
