---
title: "Docker와 wg-easy로 WireGuard VPN 구축하기"
date: 2026-12-24
description: "집의 Windows PC에서 사무실 Linux 서버 세 대에 SSH로 접속하도록 WireGuard VPN을 구성함."
categories: [devops]
tags: [wireguard, wg-easy, docker, ubuntu, linux, windows, ufw, ssh]
---

## 1. 네트워크 구성

사무실 Ubuntu 서버에 wg-easy를 설치하고 Linux A·B와 집의 Windows PC를 피어로 등록함. 사무실 공유기는 **UDP 51820**만 중앙 서버로 전달함. Windows에서 각 서버의 VPN 주소로 SSH 접속함.

| 장비 | 접속 주소 |
|---|---|
| 중앙 Ubuntu · DB | LAN `192.168.73.10`<br>VPN `10.77.40.1` |
| Linux A | LAN `192.168.73.41`<br>VPN `10.77.40.2` |
| Linux B | LAN `192.168.73.42`<br>VPN `10.77.40.3` |
| 집 Windows | VPN `10.77.40.4` |

`Endpoint`는 사무실 Linux A·B에서 `192.168.73.10:51820`, 집 Windows에서 `vpn.example.com:51820`으로 지정함.

[![Windows는 사무실 공유기를 거쳐, Linux A·B는 LAN을 통해 중앙 서버의 UDP 51820에 접속함.](/assets/images/wireguard/network.svg)](/assets/images/wireguard/network.svg)

<details markdown="1">
<summary>전체 네트워크 Mermaid 원본</summary>
<div class="language-mermaid highlighter-rouge" markdown="1">

```mermaid
flowchart TB
    W["집 Windows<br/>10.77.40.4"] -->|인터넷 · UDP 51820| R["사무실 공유기<br/>vpn.example.com"]
    A["사무실 Linux A<br/>192.168.73.41<br/>VPN 10.77.40.2"] -->|LAN · UDP| H
    R -->|UDP 51820 전달| H["중앙 Ubuntu · wg-easy<br/>192.168.73.10<br/>VPN 10.77.40.1"]
    B["사무실 Linux B<br/>192.168.73.42<br/>VPN 10.77.40.3"] -->|LAN · UDP| H
```
{: .highlight}

</div>
</details>

`10.77.40.0/24`만 터널로 보내는 IPv4 분할 터널 구성임. 세 서버 모두 VPN 주소가 있어 공유기에 정적 경로를 추가할 필요가 없음.

> IP, 도메인, 장치명, 계정과 로그는 예시임. `vpn.example.com`은 공유기의 공인 IPv4 주소나 DDNS 이름으로, `<USER>`는 대상 서버의 SSH 계정으로 교체함. 키는 장치별 발급값을 사용함.

### 핸드셰이크와 SSH 경로

WireGuard는 공개키로 피어를 식별하고 IP 패킷을 암호화해 UDP로 전송함. wg-easy는 키 발급과 설정 배포를 담당함. [핸드셰이크](https://www.wireguard.com/protocol/)가 성공해도 SSH 접속에는 별도의 방화벽 허용과 사용자 인증이 필요함.

[![클라이언트가 핸드셰이크 응답을 받은 뒤 첫 암호화 패킷으로 세션 키를 확인함.](/assets/images/wireguard/handshake.svg)](/assets/images/wireguard/handshake.svg)

<details markdown="1">
<summary>WireGuard 핸드셰이크 Mermaid 원본</summary>
<div class="language-mermaid highlighter-rouge" markdown="1">

```mermaid
sequenceDiagram
    participant C as 클라이언트
    participant H as 중앙 서버
    C->>H: 핸드셰이크 개시 · UDP 51820
    H-->>C: 핸드셰이크 응답
    C->>H: 첫 암호화 패킷 · 세션 키 확인
    H-->>C: 암호화된 응답 데이터
```
{: .highlight}

</div>
</details>

| 접속 경로 | 패킷 처리 |
|---|---|
| Windows → 중앙 서버 SSH·관리 화면 | 중앙 서버 `INPUT` |
| Windows → Linux A·B SSH | 중앙 서버 `FORWARD` → 대상 서버 `INPUT` |
| 사무실 LAN → 각 서버 SSH | 대상 서버 `INPUT` |

## 2. 중앙 Ubuntu 서버 준비

Ubuntu Server 24.04 LTS, Docker Engine 28 이상, Compose 플러그인, [wg-easy 15.5.0](https://github.com/wg-easy/wg-easy/releases/tag/v15.5.0) 기준임. [OpenSSH](https://ubuntu.com/server/docs/how-to/security/openssh-server/)를 설치하고 사무실 LAN에서 세 서버에 로그인할 수 있는지 확인함.

### 주소와 포트 충돌 확인

```bash
ip -br -4 addr
ip -4 route
ip link show wg0
sudo ss -lntup | grep -E ':(22|51820|51821)\b'
sudo ufw status verbose
```

- VPN 대역은 집·사무실 LAN, Docker 및 기존 VPN과 겹치지 않게 지정함.
- 중앙 서버의 LAN 주소를 고정함. `ens18`은 장비별 LAN 인터페이스 이름으로 교체함.
- UDP 51820, TCP 51821과 `wg0` 사용 여부를 확인함. [wg-easy 기동 시](https://github.com/wg-easy/wg-easy/blob/v15.5.0/src/server/utils/WireGuard.ts#L187-L203) 기존 `wg0`을 내릴 수 있으므로 인터페이스 충돌을 먼저 해소함.

### Docker와 WireGuard 커널 모듈

Docker가 없으면 [Snap](https://snapcraft.io/docker)으로 `sudo snap install docker`를 실행하거나 [공식 APT 저장소](https://docs.docker.com/engine/install/ubuntu/)에서 Docker Engine과 `docker-compose-plugin`을 설치함.

```bash
sudo apt update
sudo apt install -y ufw tcpdump curl python3 gnupg
sudo modprobe wireguard
sudo docker version
sudo docker compose version
sudo docker network ls
mkdir -p -m 700 "$HOME/wg-lab"
cd "$HOME/wg-lab"
```

호스트에서 모듈을 로드하므로 컨테이너에 `SYS_MODULE` 권한을 주지 않음. 부팅 시 자동 로드되지 않으면 `/etc/modules-load.d/wg-easy.conf`에 `wireguard`를 한 줄로 추가함. 이후 중앙 서버의 Compose 명령은 `~/wg-lab`에서 실행함.

### 설정 백업

> 방화벽이나 경로를 변경하면 SSH 연결이 끊길 수 있음. 별도 콘솔을 확보하고 세 서버에서 UFW와 SSH 설정을 백업함. 백업에 SSH 호스트 키가 포함되므로 접근을 제한함.

```bash
sudo tar -C / -czf "/root/wg-before-$(date +%Y%m%d-%H%M%S).tar.gz" \
  etc/ufw etc/default/ufw etc/ssh etc/sysctl.d etc/modules-load.d
sudo ufw status numbered
```

### wg-easy 저장소

**신규 설치** 시 관리자 계정과 키, 설정을 보관할 [외부 볼륨](https://docs.docker.com/reference/compose-file/volumes/#external)을 생성함. 같은 이름이 있으면 기존 볼륨이 재사용되므로 먼저 목록을 확인함.

```bash
sudo docker volume ls
sudo docker volume create wg-lab-data
```

**기존 wg-easy v15를 Host 모드로 전환**할 때는 3절의 초기화를 건너뛰고 `/etc/wireguard`의 마운트 유형을 확인함.

```bash
sudo docker inspect wg-easy | python3 -c '
import json, sys
for mount in json.load(sys.stdin)[0]["Mounts"]:
    if mount["Destination"] == "/etc/wireguard":
        print(mount["Type"], mount.get("Name", mount["Source"]))
'
```

- `volume`이면 Compose와 10절의 백업 명령에서 `wg-lab-data`를 기존 볼륨 이름으로 교체함. `bind`이면 기존 호스트 경로를 유지함.
- Bridge에서 Host로 전환하기 전 Compose와 데이터 전체를 백업하고 3절의 후크와 4절의 방화벽을 점검함.
- VPN 중단이 가능한 시간에 기존 프로젝트에서 `sudo docker compose stop wg-easy`로 중지함. 기존 컨테이너의 자동 시작을 해제하고 이름이 충돌하면 `sudo docker rename wg-easy wg-easy-before-host`로 변경함.
- 5절에서 기존 이미지 버전, 저장소와 VPN 대역을 유지함. 같은 저장소에 두 컨테이너를 동시에 연결하지 않음.

## 3. Bridge 모드 초기 설정

### `compose.setup.yaml`

초기화용 Bridge에서는 [관리 포트를 호스트 루프백에만 게시](https://docs.docker.com/engine/network/port-publishing/#publishing-ports)함. 다른 컨테이너를 이 Bridge에 연결하지 않고 UDP 포트도 공개하지 않음.

```yaml
services:
  wg-easy:
    image: ghcr.io/wg-easy/wg-easy:15.5.0
    container_name: wg-easy
    environment:
      HOST: "0.0.0.0"
      PORT: "51821"
      INSECURE: "true"
      DISABLE_IPV6: "true"
    volumes:
      - wg_config:/etc/wireguard
    ports:
      - "127.0.0.1:51821:51821/tcp"
    cap_add:
      - NET_ADMIN
    sysctls:
      net.ipv4.ip_forward: "1"
      net.ipv4.conf.all.src_valid_mark: "1"
volumes:
  wg_config:
    external: true
    name: wg-lab-data
```

```bash
sudo docker compose -f compose.setup.yaml config --quiet
sudo docker compose -f compose.setup.yaml up -d
sudo docker compose -f compose.setup.yaml ps
curl -sS -o /dev/null -w 'HTTP %{http_code}\n' http://127.0.0.1:51821/
```

정상 응답은 HTTP 200 또는 로그인 페이지로의 리다이렉트임. 응답이 없으면 `sudo docker logs --tail 60 wg-easy`로 확인함.

### 관리자 계정과 터널 설정

사무실 관리 PC에서 [SSH 로컬 포트 전달](https://man.openbsd.org/ssh.1)을 실행하고 브라우저로 `http://127.0.0.1:15181`에 접속함.

```bash
ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:15181:127.0.0.1:51821 '<USER>@192.168.73.10'
```

1. [초기 설정](https://wg-easy.github.io/wg-easy/v15.5/guides/setup/)에서 관리자 계정을 만들고 **Existing Setup → No**를 선택함.
2. **Host**에 외부 도메인이나 공인 IP를, **Port**에 `51820`을 입력함. 로그인 후 2단계 인증을 설정함.
3. **관리 패널 → 인터페이스 → CIDR 변경**에서 IPv4를 `10.77.40.0/24`로 지정함. IPv6 입력값은 유지함.
4. **후크**의 초기값을 기록함. UFW에서 전달과 접근을 관리하므로 신규 설치에서는 `PostUp`·`PostDown`의 기본 전달 허용과 MASQUERADE 규칙을 쌍으로 제거함. 나머지 후크도 비어 있는지 확인함.
5. **구성**에서 기본 허용 IP를 `10.77.40.0/24`로 지정하고 DNS는 비워 둠. 클라이언트별 방화벽 기능은 끈 상태로 유지함.

| 항목 | 적용 범위 |
|---|---|
| 마법사의 Host / Port | 클라이언트가 접속할 VPN 진입점 `vpn.example.com:51820` |
| [Compose의 `HOST` / `PORT`](https://wg-easy.github.io/wg-easy/v15.5/advanced/config/optional-config/) | 웹 UI 수신 주소 `0.0.0.0:51821`. Bridge에서는 컨테이너 내부에 적용 |
| `INSECURE=true` | HTTP 허용. SSH 또는 VPN으로 암호화한 구간에서만 사용 |
| `DISABLE_IPV6=true` | WireGuard 터널의 IPv6 설정 비활성화 |

[설정을 저장해도](https://github.com/wg-easy/wg-easy/blob/v15.5.0/src/server/utils/WireGuard.ts#L22-L27) 이미 실행된 후크의 규칙이 남을 수 있음. 서버 주소 `10.77.40.1/24`, 수신 포트 `51820`, 후크 내용을 확인한 뒤 초기화용 컨테이너와 전용 네트워크를 종료함. 외부 볼륨은 유지됨.

```bash
sudo docker exec wg-easy grep -E '^(Address|ListenPort|PreUp|PostUp|PreDown|PostDown) *=' /etc/wireguard/wg0.conf
```

```bash
sudo docker compose -f compose.setup.yaml down
sudo docker volume inspect wg-lab-data
```

관리 PC의 SSH 전달은 `Ctrl+C`로 종료함.

## 4. 중앙 서버의 IP 전달과 UFW

### 커널 설정

[Host 모드](https://docs.docker.com/engine/network/drivers/host/)는 호스트의 네트워크를 공유하므로 중앙 Ubuntu에서 커널 설정을 관리함.

```bash
sysctl net.ipv4.ip_forward net.ipv4.conf.all.src_valid_mark
sudo grep -nE 'ip_forward|src_valid_mark' /etc/sysctl.conf /etc/sysctl.d/*.conf /etc/ufw/sysctl.conf
```

`ip_forward`를 변경하면 [다른 IPv4 설정이 초기화될 수 있음](https://docs.kernel.org/networking/ip-sysctl.html). 기존 값을 기록하고 중복 설정이 없으면 `/etc/sysctl.d/90-wireguard.conf`에 저장함. **방화벽을 준비한 뒤 적용함.**

```ini
net.ipv4.ip_forward=1
net.ipv4.conf.all.src_valid_mark=1
```

`ip_forward`는 [피어 간 패킷 전달](https://wg-easy.github.io/wg-easy/v15.5/examples/tutorials/routed/)을 허용함. `src_valid_mark`는 역방향 경로 검사에 패킷 마크를 반영함.

### 수신과 전달 규칙

서버가 직접 받는 연결은 `ufw allow`, 다른 피어로 전달하는 연결은 [`ufw route allow`](https://manpages.ubuntu.com/manpages/noble/man8/ufw.8.html)로 허용함. 사무실 LAN에 공용 장비가 있다면 SSH 출발지를 관리 PC의 고정 주소로 좁힘.

```bash
# 1. 사무실 LAN에서 중앙 서버 관리
sudo ufw allow in on ens18 proto tcp from 192.168.73.0/24 to 192.168.73.10 port 22

# 2. 공유기와 사무실 Linux에서 들어오는 WireGuard UDP
sudo ufw allow in on ens18 proto udp from any to 192.168.73.10 port 51820

# 3. 중앙 서버 SSH는 등록된 VPN 피어에서 허용
sudo ufw allow in on wg0 proto tcp from 10.77.40.0/24 to 10.77.40.1 port 22

# 4. 관리 UI는 집 Windows의 VPN 주소에서만 직접 접속 허용
sudo ufw allow in on wg0 proto tcp from 10.77.40.4 to 10.77.40.1 port 51821
sudo ufw deny in proto tcp from any to any port 51821

# 5. Windows에서 Linux A와 B로 가는 SSH 전달
sudo ufw route allow in on wg0 out on wg0 proto tcp from 10.77.40.4 to 10.77.40.2 port 22
sudo ufw route allow in on wg0 out on wg0 proto tcp from 10.77.40.4 to 10.77.40.3 port 22

# 6. Linux A와 B가 서로 SSH 연결을 시작할 수 있도록 허용
sudo ufw route allow in on wg0 out on wg0 proto tcp from 10.77.40.2 to 10.77.40.3 port 22
sudo ufw route allow in on wg0 out on wg0 proto tcp from 10.77.40.3 to 10.77.40.2 port 22
sudo ufw show added
```

- 관리 포트는 **Windows 허용 → 나머지 거부** 순서임. 앞선 전체 허용·거부 규칙과 `22/tcp ALLOW Anywhere`가 남아 있는지 점검함.
- 6번 규칙은 Linux A·B가 서로 SSH 연결을 시작할 때만 필요함. 기존 연결의 응답은 UFW가 상태를 추적해 허용함.

### 방화벽 활성화와 IP 전달 적용

기존 SSH·DB 접속에 필요한 규칙을 확보한 뒤 콘솔에서 기본 정책을 적용함.

```bash
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw default deny routed
sudo ufw enable
sudo ufw status verbose
sudo ufw status numbered
```

`Status: active`와 IPv4·IPv6 규칙 순서를 확인하고 별도 터미널에서 LAN SSH 접속을 시험함.

> **TCP 51821 차단을 확인하기 전에는 `HOST=0.0.0.0`으로 기동하지 않음.** 방화벽을 준비하기 어려우면 운영용 `HOST`를 `127.0.0.1`로 설정하고 3절의 SSH 전달로만 관리함. 이 경우 VPN 주소로도 직접 접속할 수 없음.

커널 설정을 적용하고 두 값이 모두 `1`인지 확인함.

```bash
sudo sysctl -p /etc/sysctl.d/90-wireguard.conf
sysctl net.ipv4.ip_forward net.ipv4.conf.all.src_valid_mark
```

## 5. wg-easy Host 모드와 피어 발급

### 운영용 Compose 설정

4절의 방화벽 적용 후 `~/wg-lab/compose.yaml`에 저장함. 기존 IPv6 환경은 설정과 방화벽 정책을 유지함.

```yaml
services:
  wg-easy:
    image: ghcr.io/wg-easy/wg-easy:15.5.0
    container_name: wg-easy
    network_mode: host
    environment:
      PORT: "51821"
      HOST: "0.0.0.0"
      INSECURE: "true"
      DISABLE_IPV6: "true"
    volumes:
      - wg_config:/etc/wireguard
    restart: unless-stopped
    cap_add:
      - NET_ADMIN

volumes:
  wg_config:
    external: true
    name: wg-lab-data
```

Host 모드에서는 `ports`, `networks`, 컨테이너용 `sysctls`를 생략함. `NET_ADMIN`으로 호스트 경로와 방화벽을 변경할 수 있어 관리자 계정과 후크를 보호해야 함. `unless-stopped`는 Docker 재시작 시 수동 중지한 컨테이너를 제외하고 복구함.

```bash
cd "$HOME/wg-lab"
sudo docker compose config --quiet
sudo docker compose up -d
sudo docker compose ps
sudo docker exec wg-easy wg show wg0
ip -4 addr show dev wg0
sudo ss -lun 'sport = :51820'
sudo ss -ltn 'sport = :51821'
```

| 항목 | 정상 상태 |
|---|---|
| 컨테이너 | 실행 중, `PORTS` 열은 비어 있어도 정상 |
| `wg0` | `10.77.40.1/24`, UDP 51820 수신 |
| 관리 UI | `0.0.0.0:51821` 수신, UFW에서 Windows VPN 주소만 직접 접속 허용 |

`wg0`이 없으면 `sudo docker logs --tail 80 wg-easy`를 확인함. 초기 설정 화면이 다시 뜨면 계정 생성 전에 볼륨을 대조함.

> `HOST=0.0.0.0`은 모든 IPv4 주소에서 수신함. SSH 포트 전달로도 루프백에 접근할 수 있어 계정 권한을 별도로 제한함. [HTTP 관리 화면](https://wg-easy.github.io/wg-easy/v15.5/examples/tutorials/reverse-proxyless/)은 SSH나 VPN 안에서만 사용함. HTTPS는 [Caddy 구성](https://wg-easy.github.io/wg-easy/v15.5/examples/tutorials/caddy/)을 참고함.

### 장치별 피어 발급

사무실 PC에서 `Test-NetConnection 192.168.73.10 -Port 51821`의 `TcpTestSucceeded`가 `False`인지 확인함. `True`면 4절의 차단 규칙부터 수정함.

3절의 SSH 전달로 `http://127.0.0.1:15181`에 로그인함. **클라이언트 추가**에서 장치별 주소를 저장한 뒤 설정 파일을 내려받음.

| 피어 | 클라이언트 `Address`와 서버 측 `AllowedIPs` |
|---|---|
| `linux-a` | `10.77.40.2/32` |
| `linux-b` | `10.77.40.3/32` |
| `home-win` | `10.77.40.4/32` |

[WireGuard](https://www.wireguard.com/#cryptokey-routing)는 송신 시 목적지로 피어를 선택하고 수신 시 출발지를 검증함. [클라이언트 설정](https://wg-easy.github.io/wg-easy/v15.5/guides/clients/)은 세 장치에 공통 적용함.

| 설정 | 값 | 용도 |
|---|---|---|
| Allowed IPs | `10.77.40.0/24` | VPN 대역만 중앙 서버로 전송 |
| Server Allowed IPs | 비움 | [wg-easy가 피어별 /32를 자동 등록](https://github.com/wg-easy/wg-easy/blob/v15.5.0/src/server/utils/wgHelper.ts#L24-L121) |
| Persistent Keepalive | `25`초 | 유휴 시 NAT 매핑 유지, LAN에서는 선택 사항 |

`sudo docker exec wg-easy wg show wg0 allowed-ips`로 피어별 `/32`를 대조함. 주소를 변경하면 설정 파일을 다시 내려받음.

> 예시의 키는 자리표시자임. 장치별 개인키와 사전 공유키, 중앙 서버 공개키는 발급값을 유지함. 설정 파일과 QR 코드를 보호하고 비밀키 노출 시 해당 피어를 비활성화한 뒤 재발급함.

### 공유기 포트 전달

외부 UDP 51820만 `192.168.73.10:51820/udp`로 전달함. TCP 22·51821·5432는 외부에 공개하지 않음. 이중 NAT 환경은 DDNS의 공인 주소와 상위 장비의 UDP 전달 가능 여부를 확인함.

## 6. 사무실 Linux A·B 연결

### 파일 전송과 SSH 수신 규칙

LAN으로 Linux A·B에 로그인해 임시 디렉터리를 생성함. 기존 `wg0`이나 설정 파일이 있으면 덮어쓰지 않음.

```bash
sudo apt update
sudo apt install wireguard -y
sudo apt install -y ufw tcpdump netcat-openbsd
ip -br -4 addr
ip link show wg0
sudo ls -la /etc/wireguard
sudo ufw status numbered
mkdir -m 700 "$HOME/wg-import"
```

관리 PC에서 SSH 호스트 키 지문을 확인한 뒤 장치별 파일을 전송함.

```powershell
scp .\linux-a.conf '<USER>@192.168.73.41:wg-import/wg0.conf'
scp .\linux-b.conf '<USER>@192.168.73.42:wg-import/wg0.conf'
```

`ens18`은 각 Linux의 LAN 인터페이스 이름으로 교체함.

```bash
sudo ufw allow in on ens18 proto tcp from 192.168.73.0/24 to any port 22
sudo ufw allow in on wg0 proto tcp from 10.77.40.0/24 to any port 22
sudo ufw show added
sudo ss -ltnp 'sport = :22'
```

신규 장비는 기존 서비스 허용 후 `sudo ufw default deny incoming`과 `sudo ufw enable`을 실행함. 새 LAN SSH 세션을 확인한 뒤 불필요한 `22/tcp ALLOW Anywhere` 규칙을 정리함.

### 설정 파일 배치

```bash
chmod 600 "$HOME/wg-import/wg0.conf"
sudo install -d -m 700 /etc/wireguard
sudo install -o root -g root -m 600 "$HOME/wg-import/wg0.conf" /etc/wireguard/wg0.conf
sudo chmod 600 /etc/wireguard/wg0.conf
sudoedit /etc/wireguard/wg0.conf
```

**Linux A**

```ini
[Interface]
PrivateKey = <LINUX_A_PRIVATE_KEY>
Address = 10.77.40.2/32
MTU = 1420

[Peer]
PublicKey = <HUB_PUBLIC_KEY>
PresharedKey = <LINUX_A_PRESHARED_KEY>
AllowedIPs = 10.77.40.0/24
Endpoint = 192.168.73.10:51820
PersistentKeepalive = 25
```

**Linux B**

```ini
[Interface]
PrivateKey = <LINUX_B_PRIVATE_KEY>
Address = 10.77.40.3/32
MTU = 1420

[Peer]
PublicKey = <HUB_PUBLIC_KEY>
PresharedKey = <LINUX_B_PRESHARED_KEY>
AllowedIPs = 10.77.40.0/24
Endpoint = 192.168.73.10:51820
PersistentKeepalive = 25
```

- `[Interface]`는 장치의 키와 주소, `[Peer]`는 중앙 서버 설정임. `MTU`는 터널의 최대 IP 패킷 크기임. 사전 공유키 미발급 시 양쪽에서 `PresharedKey`를 생략함.
- NAT 루프백을 피하기 위해 `Endpoint`에 중앙 서버의 LAN 주소를 지정함.
- [wg-quick](https://man7.org/linux/man-pages/man8/wg-quick.8.html)은 `DNS =` 설정 시 `resolvconf`를 호출함. 기존 DNS 유지 시 해당 줄을 제거함.

### 자동 시작과 경로 검증

```bash
sudo stat -c '%U %G %a %n' /etc/wireguard/wg0.conf
sudo systemctl enable wg-quick@wg0
sudo systemctl start wg-quick@wg0
sudo systemctl status wg-quick@wg0 --no-pager
systemctl is-enabled wg-quick@wg0
systemctl is-active wg-quick@wg0
ip addr show wg0
ip route get 192.168.73.10
ip route get 10.77.40.4
ping -c 3 -W 2 10.77.40.1
sudo wg show
```

| 항목 | 기대 결과 |
|---|---|
| 파일 소유자와 권한 | `root root 600` |
| 부팅 시 자동 시작과 현재 상태 | `enabled`, `active (exited)` |
| 중앙 서버 `192.168.73.10` | 물리 LAN 인터페이스 |
| Windows `10.77.40.4` | `dev wg0` |
| `wg show` | 최근 핸드셰이크와 양방향 전송량 증가 |

ICMP 차단 시 SSH로 시험함. 설정 변경은 LAN에서 `sudo systemctl restart wg-quick@wg0`로 적용함. 확인 후 임시 파일과 다운로드 사본을 삭제함.

### Linux 간 SSH 검증

```bash
# Linux A에서 실행함.
ssh '<USER>@10.77.40.3' 'printenv SSH_CONNECTION'

# Linux B에서 실행함.
ssh '<USER>@10.77.40.2' 'printenv SSH_CONNECTION'
```

`SSH_CONNECTION`의 첫 값은 A에서 접속 시 `10.77.40.2`, B에서 접속 시 `10.77.40.3`이어야 함.

## 7. 집 Windows 연결

### 터널 가져오기

[WireGuard for Windows](https://www.wireguard.com/install/) 설치 후 **터널 추가 → 파일에서 터널 가져오기 → 편집**에서 Windows 전용 파일을 확인함.

```ini
[Interface]
PrivateKey = <HOME_WINDOWS_PRIVATE_KEY>
Address = 10.77.40.4/32
MTU = 1420

[Peer]
PublicKey = <HUB_PUBLIC_KEY>
PresharedKey = <HOME_WINDOWS_PRESHARED_KEY>
AllowedIPs = 10.77.40.0/24
Endpoint = vpn.example.com:51820
PersistentKeepalive = 25
```

`Endpoint`는 사무실 공인 주소나 DDNS로 교체함. [Windows 터널 서비스](https://github.com/WireGuard/wireguard-windows/blob/master/docs/netquirk.md)가 VPN 대역만 라우팅하도록 `AllowedIPs`에서 `0.0.0.0/0`과 `::/0`을 제거함.

### VPN 연결과 SSH 검증

SSH 전달 창을 닫고 터널을 활성화함. 최근 핸드셰이크와 전송량을 확인한 뒤 PowerShell에서 실행함.

```powershell
ipconfig
route print
Get-NetRoute -DestinationPrefix '10.77.40.0/24'
Test-NetConnection 10.77.40.1 -Port 22
Test-NetConnection 10.77.40.1 -Port 51821 -InformationLevel Detailed
Test-NetConnection 10.77.40.2 -Port 22 -InformationLevel Detailed
Test-NetConnection 10.77.40.3 -Port 22 -InformationLevel Detailed
```

`SourceAddress`가 `10.77.40.4`, `TcpTestSucceeded`가 `True`인지 확인함. `http://10.77.40.1:51821` 로그인과 각 서버의 호스트 키 지문을 확인한 뒤 SSH 인증을 시험함.

```powershell
ssh '<USER>@10.77.40.1' 'hostname && printenv SSH_CONNECTION'
ssh '<USER>@10.77.40.2' 'hostname && printenv SSH_CONNECTION'
ssh '<USER>@10.77.40.3' 'hostname && printenv SSH_CONNECTION'
```

Linux A의 `SSH_CONNECTION` 첫 값으로 Windows의 원본 VPN 주소를 확인함.

```text
10.77.40.4 49152 10.77.40.2 22
```

`ssh`가 없으면 Windows 선택적 기능에서 OpenSSH 클라이언트를 설치함. 오류 발생 시 앱의 **로그** 탭 또는 관리자 PowerShell의 [터널 서비스와 로그](https://github.com/WireGuard/wireguard-windows/blob/master/docs/enterprise.md)를 확인함.

```powershell
Get-Service -Name 'WireGuardTunnel$*' | Select-Object Name, Status, StartType
& "$env:ProgramFiles\WireGuard\wg.exe" show
& "$env:ProgramFiles\WireGuard\wireguard.exe" /dumplog | Select-Object -Last 30
```

### 관리 UI와 외부 포트 차단 검증

Linux A·B에서는 VPN으로도 관리 UI 접속이 차단돼야 함.

```bash
nc -vz -w 5 10.77.40.1 51821
```

VPN을 끈 사무실 PC에서는 LAN SSH만 성공해야 함.

```powershell
Test-NetConnection 192.168.73.10 -Port 51821
Test-NetConnection 192.168.73.10 -Port 22
Test-NetConnection 192.168.73.41 -Port 22
Test-NetConnection 192.168.73.42 -Port 22
```

VPN을 끈 집 PC에서는 사무실 공인 주소로 보낸 세 요청이 모두 실패해야 함.

```powershell
Test-NetConnection vpn.example.com -Port 51821
Test-NetConnection vpn.example.com -Port 22
Test-NetConnection vpn.example.com -Port 5432
```

[Test-NetConnection의 -Port](https://learn.microsoft.com/en-us/powershell/module/nettcpip/test-netconnection)는 TCP 검사임. UDP 51820은 외부 VPN 핸드셰이크와 양방향 통신으로 검증함.

## 8. WireGuard와 SSH 장애 진단

[![중앙 서버가 Windows의 출발지 주소를 유지한 채 wg0으로 Linux A에 패킷을 전달함.](/assets/images/wireguard/peers.svg)](/assets/images/wireguard/peers.svg)

<details markdown="1">
<summary>Windows에서 Linux A로 가는 SSH Mermaid 원본</summary>
<div class="language-mermaid highlighter-rouge" markdown="1">

```mermaid
sequenceDiagram
    participant W as Windows<br/>10.77.40.4
    participant H as 중앙 Ubuntu<br/>10.77.40.1
    participant A as Linux A<br/>10.77.40.2
    W->>H: Linux A로 SSH 요청
    Note over H: wg0 → FORWARD → wg0
    H->>A: 출발지 10.77.40.4
    Note over A: INPUT · TCP 22
    A-->>H: 10.77.40.4로 응답
    H-->>W: Windows로 전달
```
{: .highlight}

</div>
</details>

### 8.1. wg0.conf does not exist

`/etc/wireguard/wg0.conf` 경로와 숨은 `.txt` 확장자를 확인함.

```bash
sudo journalctl -u wg-quick@wg0 -b -n 40 --no-pager
sudo ls -lb /etc/wireguard
sudo stat -c '%U %G %a %n' /etc/wireguard/wg0.conf
```

6절에 따라 장치 전용 파일을 설치함. `sudo systemctl start wg-quick@wg0` 실행 후 `ip addr show wg0`로 주소를 확인함.

### 8.2. resolvconf: command not found

`DNS =` 처리에 필요한 `resolvconf`가 없으면 터널 시작에 실패할 수 있음.

```bash
sudo grep -iE '^[[:space:]]*DNS[[:space:]]*=' /etc/wireguard/wg0.conf
command -v resolvconf
systemctl is-active systemd-resolved
sudo journalctl -u wg-quick@wg0 -b -n 30 --no-pager
```

기존 DNS를 유지하려면 `DNS =`를 삭제함. 필요 시 시스템 영향을 검토한 뒤 `sudo apt install resolvconf` 또는 [systemd-resolved 분할 DNS](https://ubuntu.com/server/docs/how-to/wireguard-vpn/common-tasks/)를 적용함.

LAN에서 `sudo systemctl restart wg-quick@wg0` 실행 후 `systemctl is-active wg-quick@wg0`와 도메인 조회로 검증함. 분할 DNS는 `resolvectl status wg0`로 확인함.

### 8.3. 핸드셰이크 실패

중앙 서버에서 캡처하고 Windows에서 SSH로 접속함.

```bash
sudo docker exec wg-easy wg show wg0 listen-port
sudo docker exec wg-easy wg show wg0 latest-handshakes
sudo ufw status verbose
sudo tcpdump -nni ens18 'udp and port 51820'
```

| 접속 시각의 UDP 51820 | 점검·수정 대상 |
|---|---|
| 요청 없음 | DDNS, 외부 Endpoint, 공유기 UDP 전달 |
| 요청만 수신 | 수신 포트, UFW, 피어 공개키 |
| 응답도 송신 | 반환 경로, 양쪽 사전 공유키 |

`latest-handshakes`가 `0`이면 성공 기록이 없음. [Keepalive](https://www.wireguard.com/quickstart/#nat-and-firewall-traversal-persistence) 주기와 별개로 재접속 후 `wg show wg0`의 핸드셰이크 시각과 양방향 전송량을 확인함.

### 8.4. 중앙 서버만 SSH 접속 가능

**중앙 서버**

```bash
sysctl net.ipv4.ip_forward
sudo docker exec wg-easy wg show wg0
ip route get 10.77.40.2 from 10.77.40.4 iif wg0
sudo ufw status numbered
sudo iptables -nvL ufw-user-forward --line-numbers
sudo tcpdump --immediate-mode -l -nni any 'host 10.77.40.2 and tcp port 22'
```

**Linux A**

```bash
sudo wg show wg0
ip route get 10.77.40.4
sudo ss -ltnp 'sport = :22'
sudo tcpdump --immediate-mode -l -nni wg0 'host 10.77.40.4 and tcp port 22'
```

**Windows**

양쪽 캡처 중 한 번 접속하고 `Ctrl+C`로 종료함. 복호화된 캡처 원본은 공유하지 않음.

```powershell
ssh -v -o ConnectTimeout=30 '<USER>@10.77.40.2'
```

| 요청이 끊긴 지점 | 점검·수정 대상 |
|---|---|
| 중앙 `wg0 In` 없음 | Windows 경로와 핸드셰이크 |
| 중앙 `In`만 관찰 | `ip_forward=1`, 목적지 경로, 4절의 `wg0 → wg0` 전달 규칙 |
| 중앙 `Out` 이후 Linux A에 미도착 | 중앙 피어의 `10.77.40.2/32`, Linux A의 LAN Endpoint와 `AllowedIPs` |
| Linux A에서 SYN만 수신 | 6절의 UFW 수신 규칙, SSH 수신 주소, `.4`로 돌아가는 `wg0` 경로 |
| TCP 연결 직후 종료 | 8.5~8.7절의 SSH 로그와 접근 정책 |

Linux A에서 `AllowedIPs`가 `10.77.40.1/32`뿐이면 `.4`가 제외됨. `10.77.40.0/24`로 수정 후 SYN-ACK와 `SSH_CONNECTION`의 출발지 `10.77.40.4`를 확인함.

### 8.5. SSH banner exchange timeout

TCP 연결 후 서버의 SSH 버전 문자열을 제때 받지 못한 상태임.

```powershell
# Windows에서 실행함.
ssh -vvv -o ConnectTimeout=30 '<USER>@10.77.40.2'
```

```bash
# Linux A에서 실행함.
sudo ss -lntp 'sport = :22'
sudo journalctl -u ssh.service -u ssh.socket --since '5 minutes ago' --no-pager
```

22번 포트의 수신 프로세스와 처리 지연, 8.4절의 응답 경로를 점검함. 수정 후 `Remote protocol version`과 키 교환이 이어져야 함.

### 8.6. SSH Connection reset

Linux A의 로그와 TCP RST 방향으로 인증 전 접근 제한, [MaxStartups](https://man.openbsd.org/sshd_config#MaxStartups), 중간 필터의 거부 여부를 확인함.

```bash
sudo sshd -t
sudo sshd -T | grep -Ei 'maxstartups|allowusers|denyusers|pubkeyauthentication'
sudo journalctl -u ssh.service -u ssh.socket --since '5 minutes ago' --no-pager
sudo tcpdump -nni wg0 'host 10.77.40.4 and tcp port 22 and (tcp[tcpflags] & tcp-rst != 0)'
```

`sshd_config` 변경 전 백업과 콘솔을 확보함. 원인이 확인된 규칙만 수정하고 `sudo sshd -t` 통과 후 `sudo systemctl reload ssh.service`로 반영함. 새 세션에서 키 인증과 명령 실행을 확인함.

### 8.7. refused connect from 10.77.40.4

[OpenSSH 6.7](https://www.openssh.org/txt/release-6.7)부터 공식 소스에서 libwrap 지원이 제거됨. 배포판의 SSH가 TCP Wrappers를 지원할 때만 아래 설정을 적용함.

```bash
sudo journalctl -b --since '5 minutes ago' | grep -i 'refused connect'
ldd /usr/sbin/sshd | grep libwrap
apt-cache depends openssh-server | grep libwrap
sudo grep -nEv '^[[:space:]]*(#|$)' /etc/hosts.allow /etc/hosts.deny
```

```text
sshd: refused connect from 10.77.40.4 (10.77.40.4)

/etc/hosts.allow
sshd: 192.168.73.
sshd: 10.77.40.0

/etc/hosts.deny
ALL: ALL
```

`192.168.73.`은 접두사이고 `10.77.40.0`은 단일 주소임. [판정 순서](https://manpages.ubuntu.com/manpages/noble/man5/hosts_access.5.html)는 허용 목록 → 거부 목록 → 기본 허용임. 위 예시에서 `.4`는 `ALL: ALL`로 차단됨.

```bash
sudo cp -a /etc/hosts.allow "/etc/hosts.allow.bak.$(date +%Y%m%d-%H%M%S)"
sudoedit /etc/hosts.allow
```

Linux A에서 기존 SSH 접속을 유지한 채 허용 주소만 수정함.

```text
sshd: 192.168.73.0/255.255.255.0
sshd: 10.77.40.4, 10.77.40.3
```

Linux B에서는 마지막 주소를 `10.77.40.2`로 변경함. 전체 거부 규칙은 새로 추가하지 않음. 새 SSH 세션에서 로그인 성공과 거부 로그 유무를 확인함.

### 8.8. NAT 이후 원본 IP 유실

`wg0`은 Bridge 모드에서 컨테이너 내부에 생성되고 Host 모드에서는 호스트와 공유됨. Bridge에서 `-o eth0 -j MASQUERADE`가 적용되면 호스트 SSH에는 컨테이너 주소가 기록됨. 다른 LAN 서버에서는 [Docker의 추가 NAT](https://docs.docker.com/engine/network/drivers/bridge/)로 호스트 LAN 주소가 보일 수 있음. `wg0 → wg0`은 해당 `eth0` 규칙에서 제외됨.

```bash
sudo iptables -V
sudo iptables -nvL FORWARD --line-numbers
sudo iptables -t nat -nvL POSTROUTING
sudo docker exec wg-easy iptables -V
sudo docker exec wg-easy iptables -t nat -nvL POSTROUTING
```

[wg-easy 15.5.0](https://github.com/wg-easy/wg-easy/blob/v15.5.0/Dockerfile#L53-L69)은 `iptables-legacy`를 사용함. 호스트가 `iptables-nft`라면 두 규칙 집합을 대조함.

```bash
sudo iptables-legacy -nvL FORWARD
sudo iptables-legacy -t nat -nvL POSTROUTING
```

Docker [iptables 백엔드](https://docs.docker.com/engine/network/firewall-iptables/)의 `DOCKER-USER`는 DNAT 이후에 적용됨. [nftables 백엔드](https://docs.docker.com/engine/network/firewall-nftables/)는 이 체인을 생성하지 않음.

`ipv4_address`를 바꿔도 NAT는 유지됨. 3~5절의 Host 구성에서 해당 경로의 NAT 규칙만 정리하고 새 SSH 세션의 `SSH_CONNECTION`에서 `10.77.40.4`를 확인함.

### 8.9. Windows 연결 성공, Linux 연결 실패

Linux의 Endpoint, 경로 중복, 키 재사용을 확인함.

```bash
sudo systemctl status wg-quick@wg0 --no-pager
sudo wg show wg0
ip -4 rule show
ip route get 192.168.73.10
ip route get 10.77.40.4
```

`wg0`이 없으면 8.1~8.2절을 점검함. `192.168.73.10:51820`은 LAN으로, `10.77.40.4`는 `wg0`으로 향해야 함. 중복 키는 재발급함. LAN에서 터널을 재시작한 뒤 세 피어의 송수신량과 SSH 접속을 확인함.

## 9. 중앙 서버의 PostgreSQL과 별도 LAN 장비 접속

### PostgreSQL 직접 접속

[![사무실 PC는 LAN 주소로, 집의 Windows PC는 VPN 주소로 중앙 서버의 PostgreSQL에 접속함.](/assets/images/wireguard/lan.svg)](/assets/images/wireguard/lan.svg)

<details markdown="1">
<summary>LAN과 VPN을 통한 DB 접속 Mermaid 원본</summary>
<div class="language-mermaid highlighter-rouge" markdown="1">

```mermaid
flowchart TB
    W["집 Windows<br/>10.77.40.4"] -->|VPN| V["중앙 서버 · wg0<br/>10.77.40.1"]
    M["사무실 관리 PC<br/>192.168.73.50"] -->|LAN| L["중앙 서버 · ens18<br/>192.168.73.10"]
    V -->|INPUT| D["PostgreSQL<br/>TCP 5432"]
    L -->|INPUT| D
```
{: .highlight}

</div>
</details>

중앙 Ubuntu에 직접 설치한 DB로 가는 LAN·VPN 요청은 모두 `INPUT`에서 처리함. 수신 주소와 방화벽, DB 설정 경로를 확인함.

```bash
sudo ufw status numbered
sudo ss -ltnp 'sport = :5432'
sudo -u postgres psql -c 'SHOW listen_addresses'
sudo -u postgres psql -c 'SHOW config_file'
sudo -u postgres psql -c 'SHOW hba_file'
sudo -u postgres psql -c 'SHOW ssl'
```

VPN에서는 집 Windows만 허용함. `prepend`는 기존 거부 규칙보다 앞에 추가하므로 예외 허용 여부와 다른 피어의 허용 범위를 확인함.

```bash
sudo ufw prepend allow in on wg0 proto tcp from 10.77.40.4 to 10.77.40.1 port 5432
sudo ufw status numbered
```

사무실 관리 PC도 새로 허용할 때만 다음 규칙을 추가함.

```bash
sudo ufw prepend allow in on ens18 proto tcp from 192.168.73.50 to 192.168.73.10 port 5432
```

`postgresql.conf`와 `pg_hba.conf`를 백업함. 기존 수신 주소를 유지하고 [`listen_addresses`](https://www.postgresql.org/docs/current/runtime-config-connection.html)에 VPN 주소를 추가함.

```ini
listen_addresses = 'localhost,192.168.73.10,10.77.40.1'
```

주소 변경 시 DB 재시작이 필요함. 부팅 시 DB가 `wg0`보다 먼저 시작하면 VPN 주소 바인딩이 누락될 수 있으므로 `ss`로 재확인함.

TLS·SCRAM 사용 시 `pg_hba.conf`에 대상 DB와 역할을 지정함. [처음 일치한 인증 규칙](https://www.postgresql.org/docs/current/auth-pg-hba-conf.html)이 적용됨.

```text
hostssl  <DB_NAME>  <DB_ROLE>  10.77.40.4/32  scram-sha-256
# 사무실 관리 PC도 허용할 때만 다음 줄의 주석을 해제함.
# hostssl  <DB_NAME>  <DB_ROLE>  192.168.73.50/32  scram-sha-256
```

인증 규칙만 변경한 경우 `SELECT pg_reload_conf();`로 반영함. Windows에 `psql`과 신뢰할 CA 인증서를 준비함. `host`는 [인증서 검증](https://www.postgresql.org/docs/current/libpq-ssl.html)용 이름임. 암호는 명령줄에 입력하지 않음.

```powershell
Test-NetConnection 10.77.40.1 -Port 5432
psql 'host=<DB_TLS_NAME> hostaddr=10.77.40.1 port=5432 dbname=<DB_NAME> user=<DB_ROLE> sslmode=verify-full'
```

직접 연결한 세션에서 [접속 주소](https://www.postgresql.org/docs/current/functions-info.html)를 확인함. 예상값은 클라이언트 `10.77.40.4`, 서버 `10.77.40.1`임.

```sql
SELECT inet_client_addr() AS client_ip, inet_server_addr() AS server_ip;
```

### SSH 포트 전달

SSH 전달과 로컬 DB 접속 권한이 있으면 TCP 5432를 개방하지 않고 접속 가능함.

```powershell
ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:15432:127.0.0.1:5432 '<USER>@10.77.40.1'
```

Windows 접속 주소는 `127.0.0.1:15432`, DB에서 본 출발지는 `127.0.0.1`임. Docker Bridge에 게시한 DB는 [Docker와 UFW의 처리 순서](https://docs.docker.com/engine/network/packet-filtering-firewalls/#docker-and-ufw)를 별도로 확인함.

### VPN 미설치 LAN 장비의 HTTPS 접속

Windows의 `AllowedIPs`를 `10.77.40.0/24, 192.168.73.30/32`로 변경해 적용함. 중앙 서버의 피어별 `/32`는 유지함.

```bash
# 중앙 서버
sudo ufw route allow in on wg0 out on ens18 proto tcp from 10.77.40.4 to 192.168.73.30 port 443

# 별도 LAN 장비에서 실행함. ens18은 해당 장비의 LAN 인터페이스임.
sudo ufw allow in on ens18 proto tcp from 10.77.40.4 to 192.168.73.30 port 443
ip route get 10.77.40.4
# 반환 경로가 없을 때만 임시 경로를 추가함.
sudo ip route add 10.77.40.0/24 via 192.168.73.10 dev ens18
ip route get 10.77.40.4
```

LAN 장비에서 `via 192.168.73.10`, Windows에서 `Test-NetConnection 192.168.73.30 -Port 443` 성공을 확인함. 영구 적용 시 Netplan 설정을 백업한 뒤 `routes`에 같은 경로를 추가하고 콘솔에서 [`netplan try`](https://netplan.readthedocs.io/en/stable/netplan-try/)로 검증함.

- [공유기 정적 경로](https://wg-easy.github.io/wg-easy/v15.5/examples/tutorials/routed/)는 목적지 `10.77.40.0/24`, 다음 홉 `192.168.73.10`으로 설정함. 비대칭 경로로 응답이 차단되면 LAN 장비에 직접 경로를 추가함.
- 반환 경로 변경이 어려우면 해당 흐름에만 `MASQUERADE`를 적용함. 장치별 권한은 NAT 전에 검사하고 LAN 장비에서는 변환된 출발지 `192.168.73.10`을 허용함.

## 10. 자동 시작과 백업·복원

### 장비별 자동 시작

중앙 서버는 wg-easy가 `wg0`을 관리하므로 `wg-quick@wg0`을 중복 실행하지 않음. [Docker Snap](https://github.com/canonical/docker-snap)은 [서비스](https://snapcraft.io/docs/how-to-guides/manage-snaps/control-services/)의 Startup과 Current를 확인함.

```bash
# Snap Docker
snap services docker
systemctl is-enabled snap.docker.dockerd.service
systemctl is-active snap.docker.dockerd.service
```

일반 Docker Engine은 `systemctl is-enabled docker.service`와 `systemctl is-active docker.service`로 확인함. 자동 시작이 꺼져 있으면 기존 서비스에 미칠 영향을 확인한 뒤 Snap은 `sudo snap start --enable docker.dockerd`, 일반 설치는 `sudo systemctl enable --now docker.service`로 활성화함.

```bash
# 중앙 서버 공통
sudo docker inspect wg-easy | python3 -c 'import json,sys; print(json.load(sys.stdin)[0]["HostConfig"]["RestartPolicy"]["Name"])'
sudo docker ps --filter name=wg-easy
ip -4 addr show dev wg0
sysctl net.ipv4.ip_forward
sudo docker exec wg-easy wg show wg0
```

[`restart: unless-stopped`](https://docs.docker.com/engine/containers/start-containers-automatically/)에서 수동 중지한 컨테이너는 `sudo docker compose start wg-easy`로 재가동함.

Linux A·B에서 각각 `enabled`, `active`, 할당 주소와 핸드셰이크를 확인함.

```bash
systemctl is-enabled wg-quick@wg0
systemctl is-active wg-quick@wg0
ip -4 addr show dev wg0
sudo wg show wg0
```

### 권한 회수와 모니터링

- 장치별 키를 발급함. 분실 시 피어를 비활성화하고 IP 재사용 전 UFW·SSH·DB 권한을 회수함.
- 별도 세션에서 SSH 키 인증을 검증한 뒤 암호 로그인을 제한함.
- 시험 전후 `sudo docker exec wg-easy wg show wg0 latest-handshakes`와 `sudo docker exec wg-easy wg show wg0 transfer`를 비교함.
- 로그 공유 시 계정·주소·도메인·공개키를 가림. `wg showconf`와 `wg show all dump`에는 비밀키가 포함될 수 있음.

### 외부 볼륨 백업

[Docker 볼륨 백업](https://docs.docker.com/engine/storage/volumes/#back-up-restore-or-migrate-data-volumes) 대상은 `/etc/wireguard`임. `wg-lab-data`는 실제 볼륨 이름으로 교체함. PostgreSQL 데이터는 별도 백업함.

> 백업 중 VPN이 끊기므로 LAN이나 콘솔에서 실행함. 비밀키가 포함된 암호화 백업은 서버 외부에 보관하고 암호는 분리 관리함.

```bash
cd "$HOME/wg-lab"
sudo docker compose config --quiet
sudo docker volume inspect wg-lab-data
sudo docker pull alpine:3.22
command -v gpg
df -h .
```

사전 점검이 모두 성공한 경우에만 Bash에서 실행함. 백업 실패 시에도 `EXIT` 트랩으로 wg-easy 재시작을 시도함.

```bash
(
  set -euo pipefail
  umask 077
  backup_dir="$HOME/wg-backup-$(date +%Y%m%d-%H%M%S)"
  mkdir -m 700 "$backup_dir"
  cp compose.yaml "$backup_dir/"
  sudo docker volume inspect wg-lab-data >/dev/null
  sudo docker compose stop wg-easy
  trap 'sudo docker compose start wg-easy' EXIT
  sudo docker run --rm --network none \
    --mount type=volume,src=wg-lab-data,dst=/data,readonly \
    alpine:3.22 tar -C /data -czf - . |
    gpg --symmetric --output "$backup_dir/config.tar.gz.gpg"
  gpg --decrypt "$backup_dir/config.tar.gz.gpg" | tar -tzf - >/dev/null
  printf '백업 위치 %s\n' "$backup_dir"
)
sudo docker compose ps
sudo docker exec wg-easy wg show wg0
```

### 격리 환경 복원

시험 서버에서 `sudo docker volume ls`로 `wg-lab-restore`가 없는지 확인함. 같은 이름이면 [기존 볼륨이 재사용됨](https://docs.docker.com/reference/cli/docker/volume/create/). GPG와 이미지를 준비하고 신뢰할 수 있는 백업 디렉터리에서 실행함.

```bash
set -o pipefail
sudo docker volume create wg-lab-restore
gpg --decrypt config.tar.gz.gpg |
  sudo docker run --rm -i --network none \
    --mount type=volume,src=wg-lab-restore,dst=/data \
    alpine:3.22 tar -C /data -xzf -
```

복사한 `compose.yaml`의 `volumes.wg_config.name`을 `wg-lab-restore`로 변경함. 격리 환경에서 같은 버전으로 기동한 뒤 피어 목록과 폐기 여부를 대조함. 같은 키의 서버를 운영망에 중복 연결하지 않음. UFW·sysctl·공유기 설정은 별도 복원함.

## 11. 최종 점검표

- [ ] 공유기에서 중앙 서버로 UDP 51820만 전달
- [ ] `docker compose ps`로 wg-easy 실행, `wg show wg0`으로 세 피어의 핸드셰이크·송수신 증가 확인
- [ ] Linux A·B는 LAN 주소, 집 Windows는 외부 주소로 터널 연결
- [ ] Windows에서 중앙 서버와 Linux A·B에 SSH 로그인 후 장비명 확인
- [ ] Windows에서 접속한 경우 Linux A·B의 `SSH_CONNECTION` 첫 값이 `10.77.40.4`인지 확인
- [ ] Linux A·B 간 SSH 허용 시 양방향 로그인 확인
- [ ] 관리 화면은 집 Windows의 VPN 주소에서만 직접 접속 가능, Linux A·B와 LAN·공인 주소 경유 접속 차단
- [ ] DB 직접 접속 시 `inet_client_addr()`가 `10.77.40.4`인지 확인
- [ ] VPN 없이 사무실 LAN에서 각 서버로 SSH 접속
- [ ] 점검 시간에 중앙 서버와 Linux A·B를 한 대씩 재부팅한 뒤 터널·SSH 복구 확인
- [ ] 백업 복원 후 폐기한 피어의 비활성 상태 확인
