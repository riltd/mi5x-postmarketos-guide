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
| 附加应用 | WorkBuddy（NAS 版）+ DSH：跑在一套**自建 glibc 运行时**里，工作空间显示名自动补全（见第 13 章） |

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

### 第三方桌面应用（musl vs glibc，详见第 13 章）

| # | 现象 | 根因 | 解法 |
|---|---|---|---|
| 26 | 应用能启动，一真正执行命令就 SIGSEGV，core 栈顶是 `koffi.node` → `dlopen` | 应用内嵌的 `koffi` / `node-pty` / `ripgrep.node` 都是 **glibc** 二进制，pmOS 是 **musl** | 单独造一套 glibc 运行时 + glibc 版 node，**只改解释器** |
| 27 | `patchelf --set-rpath` 改完 node 直接 Segmentation fault | 这个 120MB 二进制不兼容 rpath 改写（试两轮都崩） | 只 `--set-interpreter`，库路径交给 `LD_LIBRARY_PATH` |
| 28 | `apk add gcompat` 之后 koffi 仍然崩 | gcompat 的兼容层覆盖不到 FFI 的 `dlopen` | 别在兼容层上耗，直接上真 glibc |
| 29 | 新建空间弹"删除失败，请重试"，但其实什么都没删 | 上一次失败留下的**空壳目录**占了名字，daemon 返回 `CONFLICT: Workspace already exists`，前端把这个错误错译成删除失败 | `wb-ws clean`（移走空目录 + 删 `workspaces` 表记录） |
| 30 | 空间列表所有条目都没有名字 | `workspaces:list` 里 `label` 写死为 `""`；真实显示名存在独立 json，且只有前端"重命名"对话框会写它 | 调 `wb:workspaces:setDisplayName`，或在 adapter 加自动补名钩子 |
| 31 | 直接调 `wb:workspaces:setDisplayName` 报 `reading 'workspaceId'` | `wb:` 前缀方法只能经 `wb:invoke` 转发，参数位置不同 | 用 `wb:invoke` 包一层：`[方法名, ctx, 参数]` |
| 32 | 日志反复刷 `worktreeTask:listLocalBranches ... spawn git ENOENT`，分支切换 / worktree / 提交类功能静默失效 | pmOS 默认不带 git，应用 `spawn('git')` 直接失败 | `apk add git`（2.52.1，约 20MB）。服务跑在 systemd 的精简 PATH 下，装进 `/usr/bin` 即可，无需改服务配置 |
| 33 | 侧边栏「空间」恒为 0，但本地明明有 14 个空间且都有名字 | 「空间」只归集**带本地 `cwd`** 的任务；从账号同步下来的云端会话是 `transport='cloud'`、`cwd=''`，按设计不入任何空间分组 | 不是 bug，无需改数据。新建任务时选择本地工作空间并发一条，该空间即出现在「空间」下 |

### 包管理 / 系统升级（apk 3 与 Sxmo 残留）

| # | 现象 | 根因 | 解法 |
|---|---|---|---|
| 34 | `apk fix` / `apk upgrade` 永远报 `trying to overwrite usr/share/applications/mimeapps.list owned by sxmo-utils`，phosh 桌面包因此升不上去 | 当初试 Sxmo 装的 `sxmo-utils` 仍持有该文件归属，phosh 要装同名文件必撞 | 见下方"解除文件归属冲突"：从 apk 数据库里抹掉 sxmo-utils 对该文件的登记，再让 phosh 重装接管 |
| 35 | 只想修一个冲突，`apk fix` 却连 openssh-server、`postmarketos-ui-phosh` 一起重装，还跑了 boot-deploy 重新生成 boot | `fix` 会重装所有校验不一致的包；phosh 的 post-install 会触发 boot-deploy | 属正常现象。boot-deploy 只按同一内核重写引导，不影响启动，也不改 `extlinux.conf` 的缩进 |

**解除文件归属冲突（踩坑 #34 的具体操作）**

`--force-overwrite` 在 apk-tools 3.0.11 上对**跨包**冲突无效（它只处理"磁盘上有同名文件"这一种情况），所以只能改登记。改动面很小，且完全可回滚：

```bash
# 1) 备份两样东西：文件本身 + apk 已装数据库
cp -a /usr/share/applications/mimeapps.list /root/mimeapps.list.bak-sxmo
cp -a /lib/apk/db/installed /root/apk-installed.bak-$(date +%s)

# 2) 在 sxmo-utils 包段里找到这三行（F:/R:/Z: 一组），删掉
grep -n "mimeapps" -B1 -A1 /lib/apk/db/installed
#   F:usr/share/applications
#   R:mimeapps.list
#   Z:Q1PfvNPozKsVJ0pLHwVhT2lEv5XhQ=
# 注意：/usr/share/sxmo/xdg/mimeapps.list 是另一个文件，不要动

# 3) 删掉后 apk 会认为该文件无主，此时让 phosh 重装接管
apk info -W /usr/share/applications/mimeapps.list   # → Could not find owner package
apk fix postmarketos-ui-phosh
apk info -W /usr/share/applications/mimeapps.list   # → owned by postmarketos-ui-phosh-25-r2

# 4) 收尾校验
apk fix                          # 应零错误
apk upgrade --simulate | grep -i error   # 应无输出
```

**副作用（要知道）**：文件内容随之换成 phosh 版，默认打开方式从 sxmo 那套（nsxiv / mpv-music / zathura / sxmo-phone-menu）变成 phosh 的（Loupe / firefox-esr / Calls / Chatty）。这是 phosh 桌面本该有的配置，顺带修好了 `x-scheme-handler/tel` 指向已不存在的 `sxmo-phone-menu.desktop` 的断链。sxmo 的包本身一个没卸，它将来升级时这个文件可能再撞一次，按同样四步处理即可。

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

## 13. 附加篇：WorkBuddy / DSH 跑在 musl 设备上（glibc 运行时 + 工作空间显示名）

> 这一段不在"刷机"主线里，属于把手机当**长期在线小服务器**之后的复用：在上面跑 WorkBuddy（NAS 版）和 DSH 这类桌面级 Node 应用。两个坑都很典型——**glibc 二进制跑在 musl 上**、以及**中间件把错误翻译错了**。

### 13.1 症状：能启动，一干活就 SIGSEGV

现象很迷惑：`systemctl start` 正常、页面能打开、改配置也不崩；但只要让它真正执行一次命令，整个进程就没了。`journalctl` 里是 SIGSEGV，core 的栈顶固定停在：

```
koffi.node → do_init_fini → dlopen
```

根因：这套应用是**按 glibc 编译**的，而 postmarketOS 是 **musl**。至少三处原生模块是 glibc 二进制：

| 模块 | 路径 | 报错形态 |
|---|---|---|
| `koffi`（FFI） | `runtime/node_modules/koffi` | `dlopen` 时直接段错误 |
| `node-pty` | `@lydell/node-pty-linux-arm64/prebuilds/linux-arm64/pty.node` | 依赖 `libc.so.6` |
| `ripgrep` | `cli/vendor/ripgrep/arm64-linux/ripgrep.node` | `Error relocating … gnu_get_libc_version: symbol not found` |

所以"重启三次都不崩、一用就崩"——启动路径不加载这些模块，真正干活才加载，崩溃点和启动看起来毫无关系。

先试过、**确认无效**的偏方（别再花时间）：

- `apk add gcompat` → koffi 仍然 SIGSEGV（兼容层覆盖不到 FFI 的 `dlopen`）
- 把 koffi 3.1.1 的 native 塞给 koffi 2.16.2 → `Mismatched native Koffi modules`
- 换 musl 分支的包 → 上游没有对应构建

### 13.2 造一套 glibc 运行时

思路：**不动系统**，在 `/opt` 下放一套 Debian 的 glibc + 官方 glibc 版 Node，让这一个服务用它跑。

```bash
# 1) 三件套（Debian stable arm64，用清华镜像，共约 27MB 解包后）
cd /opt/glibc-dl
wget https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/g/glibc/libc6_2.41-12+deb13u5_arm64.deb
wget https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/g/gcc-14/libstdc++6_14.2.0-19_arm64.deb
wget https://mirrors.tuna.tsinghua.edu.cn/debian/pool/main/g/gcc-14/libgcc-s1_14.2.0-19_arm64.deb
mkdir -p /opt/glibc/root
for f in *.deb; do dpkg-deb -x "$f" /opt/glibc/root; done

# 2) 官方 Node（glibc 版，绝对不要用 Alpine 的 node）
wget https://nodejs.org/dist/v24.22.3/node-v24.22.3-linux-arm64.tar.xz
tar -xJf node-v24.22.3-linux-arm64.tar.xz -C /opt
mv /opt/node-v24.22.3-linux-arm64 /opt/node-glibc

# 3) 只改解释器（关键）
apk add patchelf
cp /opt/node-glibc/bin/node /opt/node-glibc/bin/node.orig
patchelf --set-interpreter \
  /opt/glibc/root/usr/lib/aarch64-linux-gnu/ld-linux-aarch64.so.1 \
  /opt/node-glibc/bin/node

# 4) 验证
export LD_LIBRARY_PATH=/opt/glibc/root/usr/lib/aarch64-linux-gnu:/opt/glibc/root/lib/aarch64-linux-gnu:/opt/node-glibc/lib
/opt/node-glibc/bin/node -v          # v24.22.3
/bin/sh -c 'echo musl ok'            # 确认系统命令在同环境下不受影响
```

**坑（最容易踩）**：`patchelf --set-rpath` 会让这个 120MB 的 node 二进制**直接 Segmentation fault**，两轮复现。只能用「**改解释器 + `LD_LIBRARY_PATH`**」这一条路。

### 13.3 用 drop-in 把服务切过去

`configs/workbuddy-10-glibc.conf`：

```ini
[Service]
Environment=WB_NODE_BIN=/opt/node-glibc/bin/node
Environment=LD_LIBRARY_PATH=/opt/glibc/root/usr/lib/aarch64-linux-gnu:/opt/glibc/root/lib/aarch64-linux-gnu:/opt/node-glibc/lib
```

主单元里 `ExecStart=/opt/node-glibc/bin/node /root/workbuddy/adapter/server.mjs`。注意 `WB_NODE_BIN` 也要指过去——应用是用它拉起子进程（codebuddy CLI）的，只改 `ExecStart` 会变成"父进程 glibc、子进程 musl"，照样崩。

再顺手管住 core dump，3.5G 内存的机器存不下 1G 的 core：

```ini
# /etc/systemd/coredump.conf.d/10-limit.conf
[Coredump]
Storage=none
ProcessSizeMax=0
```

验收四条：`node -v` 是 glibc 版、`ripgrep.node` 能 `require`、`node-pty` 能真起一个 pty 拿到输出、`koffi` 版本正常；外加 SEGV 计数为 0。

### 13.4 第二个坑：新建空间"删除失败"，列表里还"看不到"

现象有三种，其实是**两个根因**：

| 现象 | 真实原因 |
|---|---|
| 新建空间后列表里没有/只有时间戳目录 | 显示名从来没被写入过（见下） |
| 新建同名空间弹**"删除失败，请重试"** | 名字被上一次失败留下的**空壳目录**占住，daemon 返回 `CONFLICT`，前端把这条错误错译成"删除失败" |
| 会话报 `UNKNOWN_STOP_REASON` / "知识库未连接" | 插件侧云端不通，与空间无关 |

**根因一：CONFLICT 被翻译成"删除失败"。** 看中间件日志能一眼定性：

```
hostInvoke wb:workspaces:generate  args=[{"name":"SAP"}]
host ERROR wb:invoke {"code":4002,"message":"Workspace already exists","bizCode":"CONFLICT"}
```

紧接着前端上报一条 `actionName:"删除失败，请重试"`——**提示是假的**，实际是重名。判据：磁盘上 `workbuddy/<名字>` 是个空目录，且 `workspaces` 表里有这个 path。

**根因二：显示名根本没人写。** 中间件里 `workspaces:list` 是这么返回的：

```js
out.push({ path: t, label: "" });   // label 写死为空
```

真正的名字存在独立文件 `<配置目录>/workspace-display-names.json`，而**全系统只有前端"重命名工作空间"对话框**会写它。正常新建流程从不写 → 列表永远无名。

### 13.5 三种修法（按根治程度递增）

**A. 清残留**（修"删除失败"）

```bash
wb-ws clean
```

它把空壳目录移到 `.stale-workspaces/` 并从 `workspaces` 表删除对应记录，名字立刻可用。

**B. 补显示名**（修"看不到名字"）。调中间件自己的方法，参数 `{workspaceId, displayName, path}`，且**必须用 `wb:invoke` 包一层**：

```json
{"kind":"hostInvoke","id":"t1","channel":"wb:invoke",
 "args":["wb:workspaces:setDisplayName",{},
         {"workspaceId":"/root/workbuddy-data/workbuddy/SAP",
          "displayName":"SAP",
          "path":"/root/workbuddy-data/workbuddy/SAP"}]}
```

直接调 `wb:workspaces:setDisplayName` 通道会报 `Cannot read properties of undefined (reading 'workspaceId')`——`wb:` 前缀的方法都只能经 `wb:invoke` 转发。

**C. 根治：在 adapter 里挂钩子**（补丁：`configs/workbuddy-adapter-autolabel.patch`）。在 `wb:workspaces:generate` 的回包处，成功后自动写一次显示名；时间戳目录自动转成"会话 MM-DD HH:mm"：

```js
function deriveWorkspaceLabel(p) {
  const base = String(p || '').split('/').filter(Boolean).pop() || '';
  const m = base.match(/^(\d{4})-(\d{2})-(\d{2})-(\d{2})-(\d{2})-(\d{2})$/);
  if (m) return `会话 ${m[2]}-${m[3]} ${m[4]}:${m[5]}`;
  return base;
}
```

**坑（我自己踩的）**：钩子里判断通道名**不能用 `pending.channel`**——`wb:` 前缀的调用会被统一转发成 `wb:invoke`，`pending.channel` 永远是 `wb:invoke`，钩子会静默不触发。要在 `invoke()` 里另存一个 `chan = args[0]`，再用它判断。另外钩子代码必须放在类外面（我第一次插进类体，直接语法错误把服务搞成重启循环）。

验证：新建一个临时空间，日志里应出现 `auto display name: xxx <- /path`。

### 13.6 附带的命令行工具：`wb-ws`

`configs/wb-ws`（shell 包装，负责 `LD_LIBRARY_PATH`）+ `configs/wb-ws.js`（逻辑），装到 `/usr/local/bin/wb-ws` 与 `/usr/local/lib/wb-ws.js`：

```bash
wb-ws list                      # 列空间（已合并显示名）
wb-ws new SAP                   # 后台直接建空间（绕开 UI）
wb-ws label SAP "SAP 主数据"      # 改显示名
wb-ws relabel                   # 给所有无名空间批量补名
wb-ws clean                     # 清空壳目录 + 对应数据库记录
```

原理就是直连 `ws://127.0.0.1:28471/_wb/ws?mode=host&token=<WB_TOKEN>` 发 `hostInvoke` 帧。**注意：服务端不会先发 open 帧**，`on('open')` 之后延时约 500ms 直接发消息即可；如果先等一个 `"open"` 消息再发，会一直等到超时。

### 13.7 自检

```bash
systemctl is-active workbuddy        # active
wb-ws list                           # 每个条目都有名字
tail -5 /root/workbuddy-data/logs/adapter.log
```

---

## 14. 附录：配置文件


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
├── 53_websvc.nft                     # 防火墙放行
├── workbuddy-10-glibc.conf           # systemd drop-in：切到 glibc node
├── wb-ws                             # 空间管理工具（shell 包装）
├── wb-ws.js                          # 空间管理工具（实现）
└── workbuddy-adapter-autolabel.patch # 新建空间自动补显示名的补丁
```

`tools/dev.py` 是一个 SSH + doas 的远程执行小工具，批量改配置时很省事：

```bash
set PHONE_HOST=192.168.1.48
python tools/dev.py root "systemctl status tinydm"
```

---

## 15. 参考

- lk2nd：<https://github.com/msm8916-mainline/lk2nd>
- postmarketOS 设备页：<https://wiki.postmarketos.org/wiki/Xiaomi_Mi_5X_(xiaomi-tiffany)>
- pmOS 主线的 msm8953 端口：<https://gitlab.com/postmarketOS/pmaports>
- fcitx5：<https://fcitx-im.org/wiki/Fcitx_5>
- wvkbd：<https://github.com/jjsullivan5196/wvkbd>

---

**免责声明**：刷机会清空数据、可能变砖。文中命令按本机（Mi 5X / pmOS v25.12 / 内核 6.17.7-msm8953）验证，其它批次或其它 pmOS 版本请以 `blkid`、`fdisk -l` 的实际输出为准，不要照抄偏移与 UUID。
