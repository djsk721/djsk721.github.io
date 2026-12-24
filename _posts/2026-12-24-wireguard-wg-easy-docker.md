---
title: "Docker와 wg-easy로 WireGuard VPN 구축하기 — 집에서 사무실 Linux 서버 세 대에 SSH로 접속하기"
date: 2026-12-24
description: "Ubuntu에 wg-easy v15를 올리고 사무실 Linux 두 대와 집 Windows를 연결합니다. 공유기에는 UDP 포트 하나만 열고, 관리 화면에 직접 접속할 수 있는 장치를 지정한 뒤 SSH 접속 오류와 재부팅 후 복구를 점검합니다."
categories: [devops]
tags: [wireguard, wg-easy, docker, ubuntu, linux, windows, ufw, ssh]
---

집에서 WireGuard를 켰더니 중앙 서버에는 SSH로 접속할 수 있었지만, 바로 옆 Linux 서버에는 접속할 수 없었습니다. 처음에는 연결 시간이 초과됐고, 통신 경로를 정리한 뒤에는 SSH가 연결을 끊었습니다. 결정적인 단서는 접속하려던 Linux 서버의 로그에 있었습니다.

```text
sshd: refused connect from 10.77.40.4
```

접속을 시도한 시각에 목적지의 `sshd`가 집 PC의 VPN 주소를 기록했습니다. 최소한 그 요청은 중앙 서버를 통과해 Linux까지 도착한 셈입니다. 그래서 **목적지의 SSH 접근 규칙이 어떤 주소를 허용하는지** 확인했습니다. 허용 목록의 주소 한 줄이 왜 문제가 됐는지는 8절에서 살펴봅니다.

이 글에서는 구축 과정에서 막혔던 부분을 반영해 처음부터 따라 할 수 있는 순서로 정리했습니다. 공유기에는 **UDP 51820 하나**만 전달하고, 집에서는 VPN을 켠 뒤 세 서버의 서로 다른 VPN 주소로 접속합니다. 관리자 화면과 SSH를 구분해 방화벽을 설정하고, 마지막에 실제 접속과 차단을 각각 확인합니다.

> **예시 값 안내**
>
> 본문의 LAN·VPN 주소, 도메인, 장치 이름, 계정, 볼륨 이름과 로그는 모두 설명용으로 바꿨습니다. 실제 키는 싣지 않았습니다. `<USER>` 등 꺾쇠가 붙은 값은 꺾쇠까지 교체합니다. `127.0.0.1`은 해당 장비 자신, `0.0.0.0`은 여기서 모든 IPv4 주소에 대한 수신을 뜻합니다. 두 값은 아래 설정에서 그대로 사용합니다.

처음 설치한다면 **1~7절**까지 진행하면 됩니다. 연결이 끊기는 문제는 **8절**, PostgreSQL 연결은 **9절**, 자동 시작과 백업은 **10절**에서 다룹니다.

## 1. 먼저 접속할 주소를 정합니다

중앙 Ubuntu 서버는 기존 DB 서버를 겸합니다. Linux A와 B는 중앙 서버와 **같은 사무실 LAN**에 있고, Windows만 집에서 접속합니다. 중앙 서버에 wg-easy를 설치하고 나머지 세 장비를 각각 독립된 WireGuard 피어(Peer)로 등록합니다.

| 장비 | 사무실 LAN 주소 | VPN 주소 | 클라이언트가 사용할 `Endpoint` |
|---|---|---|---|
| 중앙 Ubuntu · DB | `192.168.73.10` | `10.77.40.1` | UDP 51820에서 수신 |
| Linux A | `192.168.73.41` | `10.77.40.2` | `192.168.73.10:51820` |
| Linux B | `192.168.73.42` | `10.77.40.3` | `192.168.73.10:51820` |
| 집 Windows | 해당 없음 | `10.77.40.4` | `vpn.example.com:51820` |

[![집 Windows는 공유기로, 사무실 Linux A와 B는 LAN으로 중앙 서버의 UDP 51820에 접속합니다.](/assets/images/wireguard/network.svg)](/assets/images/wireguard/network.svg)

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

그림의 화살표는 **터널을 처음 연결하는 방향**입니다. 터널이 열린 뒤에는 Windows에서 중앙 서버를 거쳐 Linux A와 B로 SSH 연결을 시작할 수 있습니다.

### 복사하기 전에 바꿀 값

| 본문에 나오는 값 | 자신의 환경에 맞추는 방법 |
|---|---|
| `192.168.73.0/24`, `192.168.73.10` | 사무실 LAN 대역과 중앙 서버의 고정 주소로 바꿉니다. 공유기에서 DHCP 예약을 해도 됩니다. |
| `ens18` | `ip -br -4 addr`에서 중앙 서버의 LAN 주소가 붙은 인터페이스를 찾습니다. Linux A·B에서는 각각 다시 확인합니다. |
| `10.77.40.0/24` | 사무실, 집, Docker, 기존 VPN과 겹치지 않는 대역을 고릅니다. 겹치지 않으면 예시를 그대로 써도 됩니다. |
| `vpn.example.com` | 사무실 공유기의 공인 IPv4 또는 해당 주소를 가리키는 DDNS 이름으로 바꿉니다. 예시 도메인으로는 연결되지 않습니다. |
| `<USER>` | 대상 Ubuntu에 이미 로그인할 수 있는 계정입니다. 장비마다 다를 수 있습니다. |
| `wg-lab-data` | 실습용 Docker 볼륨입니다. 기존 설치를 옮긴다면 기존 볼륨 이름을 사용합니다. |

이 예시는 **IPv4 분할 터널**입니다. VPN 주소로 향하는 트래픽만 터널을 지나고 일반 인터넷은 각 장비의 기존 회선을 이용합니다. 사무실 Linux도 VPN 주소가 있으므로 집 PC에 사무실 LAN 전체 경로를 추가하거나 공유기에 VPN 복귀 경로를 등록할 필요가 없습니다.

| 하고 싶은 일 | 접속 대상 | 중앙 서버가 처리하는 방식 |
|---|---|---|
| 집에서 중앙 서버에 SSH 접속 | `10.77.40.1:22` | 중앙 서버의 `INPUT` |
| 집에서 Linux A 또는 B에 SSH 접속 | `10.77.40.2:22` 또는 `10.77.40.3:22` | 중앙의 `FORWARD`를 지나 대상의 `INPUT` |
| 집 Windows에서 관리 화면 열기 | `http://10.77.40.1:51821` | 중앙 서버의 `INPUT` |
| 사무실에서 VPN 없이 SSH 접속 | 각 서버의 LAN 주소와 TCP 22 | 각 서버의 LAN 수신 규칙 |

사무실 LAN에서 SSH를 허용하는 것과 관리 화면을 VPN으로 제한하는 것은 별도 정책입니다. LAN은 관리자가 신뢰하는 망으로 가정합니다. 공용 기기가 섞여 있다면 LAN 전체를 허용하는 예시의 출발지를 관리 PC의 고정 주소로 좁힙니다.

### UDP 연결과 터널 안의 SSH 연결

인증서와 사용자 로그인을 사용하는 OpenVPN 구성에 익숙하다면, WireGuard에서는 공개키로 상대 장치를 식별한다고 생각하면 됩니다. 중앙 서버도 하나의 피어입니다. WireGuard가 암호화된 IP 패킷을 UDP로 운반하고, wg-easy가 키 발급과 설정 배포를 맡습니다. SSH 계정과 인증키는 별도로 관리합니다.

[![클라이언트가 지정한 Endpoint로 핸드셰이크를 시작하고 응답을 받은 뒤 첫 암호화 패킷을 보냅니다.](/assets/images/wireguard/handshake.svg)](/assets/images/wireguard/handshake.svg)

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

[핸드셰이크](https://www.wireguard.com/protocol/)가 성공하면 두 피어가 키를 확인하고 데이터를 주고받을 수 있습니다. 그렇다고 중앙 서버가 다른 피어로 트래픽을 전달하거나 대상의 SSH가 로그인을 허용한다는 뜻은 아닙니다. 첫 접속부터 **터널 → 전달 → 목적지 서비스** 순서로 확인하면 세 가지 문제를 구분할 수 있습니다.

## 2. 중앙 Ubuntu 서버 준비

명령은 Ubuntu Server 24.04 LTS, 커널 WireGuard, Docker Engine 28 이상과 Compose 플러그인, [wg-easy 15.5.0](https://github.com/wg-easy/wg-easy/releases/tag/v15.5.0)을 기준으로 정리했습니다. 실습은 사무실 LAN에서 세 서버에 SSH로 로그인할 수 있는 상태로 시작합니다. 원격으로 작업한다면 VPN이 내려가도 사용할 수 있는 콘솔이나 독립된 관리 경로를 확보합니다. SSH가 아직 없다면 [Ubuntu OpenSSH 설치 안내](https://ubuntu.com/server/docs/how-to/security/openssh-server/)에 따라 `sudo apt install openssh-server`로 준비하고 LAN 로그인을 먼저 시험합니다.

### 기존 서비스와 겹치는지 확인

중앙 서버에서 실행합니다.

```bash
ip -br -4 addr
ip -4 route
ip link show wg0
sudo ss -lntup | grep -E ':(22|51820|51821)\b'
sudo ufw status verbose
sudo docker version
sudo docker compose version
```

새 서버에서 `wg0`이 없다는 메시지는 정상입니다. 다른 VPN이 이미 `wg0`을 쓰거나 UDP 51820 또는 TCP 51821을 점유한다면 먼저 충돌을 해소합니다. 특히 [wg-easy 시작 코드](https://github.com/wg-easy/wg-easy/blob/v15.5.0/src/server/utils/WireGuard.ts#L187-L203)는 같은 이름의 인터페이스를 내렸다가 다시 올릴 수 있습니다. Host 모드로 전환하기 전에 중앙 서버에서 `wg0`이 비어 있어야 합니다.

Docker가 없는 서버라면 아래 경로 중 하나를 사용합니다. **기존 Docker에 다른 설치 방식을 덧붙이지 않습니다.**

- 이 글에서 사용한 [Snap Docker](https://snapcraft.io/docker)는 `snapd`가 준비된 Ubuntu에서 `sudo snap install docker`로 설치합니다.
- Docker 공식 저장소를 사용하는 환경은 [Ubuntu용 Docker Engine 설치 절차](https://docs.docker.com/engine/install/ubuntu/)를 따르고 `docker-compose-plugin`까지 준비합니다.

설치 후 `sudo docker version`에서 Client와 Server가 모두 나오고 `sudo docker compose version`이 동작해야 합니다. Snap을 사용한다면 작업 디렉터리는 사용자 홈 아래에 둡니다.

```bash
sudo apt update
sudo apt install -y ufw tcpdump curl python3 gnupg
sudo modprobe wireguard
sudo docker network ls
mkdir -p -m 700 "$HOME/wg-lab"
cd "$HOME/wg-lab"
```

커널 모듈은 호스트에서 준비합니다. 부팅할 때 자동 로드되지 않는 환경이라면 기존 설정을 먼저 확인하고 `sudoedit /etc/modules-load.d/wg-easy.conf`로 `wireguard` 한 줄을 저장합니다. 이 구성에서는 컨테이너에 커널 모듈을 적재하는 `SYS_MODULE` 권한을 주지 않습니다.

> **변경 전에 복구 경로를 확인합니다.** 중앙 서버와 Linux A·B 각각에서 SSH 세션을 유지하고 UFW·SSH 설정을 백업합니다. 방화벽을 활성화하거나 경로를 바꾸면 기존 연결이 끊길 수 있습니다. 아래 백업에는 호스트 키도 포함되므로 접근을 제한합니다.

```bash
sudo tar -C / -czf "/root/wg-before-$(date +%Y%m%d-%H%M%S).tar.gz" \
  etc/ufw etc/default/ufw etc/ssh etc/sysctl.d etc/modules-load.d
sudo ufw status numbered
```

이후 중앙 서버의 Compose 명령은 `$HOME/wg-lab`에서 실행합니다. 새 터미널을 열 때도 먼저 `cd "$HOME/wg-lab"`로 이동합니다.

### 새 설치와 기존 설치의 갈림길

**새 설치**라면 먼저 이름이 겹치지 않는지 확인하고 영속 볼륨을 만듭니다. wg-easy가 이 안에 관리자 정보와 장치 키, 설정을 보관합니다. Compose의 [외부 볼륨](https://docs.docker.com/reference/compose-file/volumes/#external)은 시작 전에 존재해야 합니다.

```bash
sudo docker volume ls
sudo docker volume create wg-lab-data
```

**기존 wg-easy v15를 옮기는 경우**에는 새 볼륨을 만들지 않습니다. 기존 컨테이너에서 `/etc/wireguard`에 연결된 저장소부터 확인합니다. 컨테이너 이름이 다르면 아래 `wg-easy`를 해당 이름으로 바꿉니다.

```bash
sudo docker inspect wg-easy | python3 -c '
import json, sys
for mount in json.load(sys.stdin)[0]["Mounts"]:
    if mount["Destination"] == "/etc/wireguard":
        print(mount["Type"], mount.get("Name", mount["Source"]))
'
```

출력이 `volume 이름`이면 뒤의 YAML과 백업 명령에서 `wg-lab-data`를 그 이름으로 바꿉니다. `bind 경로`이면 기존 호스트 경로를 유지합니다. 이 경우 볼륨 예시를 그대로 적용하지 말고 기존 경로를 `/etc/wireguard`에 연결합니다.

기존 설치는 **3절의 새 설치용 컨테이너를 건너뜁니다.** 먼저 기존 Compose 파일과 데이터를 백업합니다. 이름이 있는 볼륨이라면 10절의 백업 명령에서 작업 경로·파일명·볼륨 이름을 기존 값으로 맞춥니다. 바인드 마운트라면 컨테이너를 중지한 상태에서 기존 데이터 디렉터리 전체를 보관합니다.

- **Bridge에서 Host로 전환**할 때는 기존 관리 화면에서 3절의 설정값을 비교하고 4절 방화벽을 준비합니다. 작업 시간에 이전 프로젝트 디렉터리에서 `sudo docker compose stop wg-easy`로 해당 인스턴스를 중지합니다. 이때 VPN이 끊깁니다. 이전 컨테이너는 복구용으로 남겨 두고, 새 프로젝트에서 이름이 충돌하면 `sudo docker rename wg-easy wg-easy-before-host`로 중지한 컨테이너 이름을 바꿉니다. 5절에서 원래 저장소와 사용 중인 이미지 버전을 그대로 연결합니다. 네트워크 전환과 버전 업그레이드는 별도로 진행합니다.
- **이미 Host 모드**라면 설치를 반복할 필요가 없습니다. 관리 화면의 접속 범위만 조정하려면 4절 방화벽과 5절의 `HOST`를 확인합니다. 기존 파일을 수정한 후 그 디렉터리에서 `sudo docker compose config --quiet`와 `sudo docker compose up -d wg-easy`를 차례로 실행합니다. 재생성 중에는 터널이 잠시 끊길 수 있습니다.

Bridge에서 옮길 때는 중지한 이전 컨테이너의 재시작 정책을 기록하고 전환 기간에 자동 시작을 해제합니다. 두 컨테이너가 같은 저장소를 동시에 사용하지 않게 하고 `down -v`는 사용하지 않습니다. 기존 피어가 있다면 예시 주소에 맞추기 위해 운영 중인 CIDR을 변경하거나 피어를 다시 만들 필요가 없습니다.

## 3. VPN이 아직 없을 때 관리자 화면 열기

첫 클라이언트를 발급하기 전에는 VPN에 연결할 수 없으므로 **사무실에서 SSH 포트 전달**을 사용합니다. 초기 설정을 별도 Docker Bridge에서 마치면 wg-easy의 기본 네트워크 규칙을 중앙 서버에 적용하기 전에 검토할 수 있습니다.

### 초기화용 Compose 실행

새 설치에서만 다음 파일을 `compose.setup.yaml`로 저장합니다. Docker Engine 28 이상을 기준으로 관리 포트를 [서버의 루프백에만 게시](https://docs.docker.com/engine/network/port-publishing/#publishing-ports)합니다. 이 단계에서는 공유기 포트 전달이나 UDP 포트 게시가 필요 없습니다.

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

`wg_config`는 2절에서 만든 외부 볼륨을 참조합니다. `ports`의 첫 주소는 호스트의 루프백이고, `HOST`는 격리된 컨테이너 안의 웹 서버 주소입니다. `sysctls`는 이 단계에서 컨테이너 안에만 적용됩니다. `config --quiet`가 오류 없이 끝나면 다음 명령으로 넘어갑니다. 웹 서버가 준비된 뒤 HTTP 200 또는 로그인 페이지로 가는 리다이렉트가 오는지 봅니다. 응답이 없으면 `sudo docker logs --tail 60 wg-easy`로 확인합니다. 초기화용 프로젝트의 Bridge에는 다른 컨테이너를 연결하지 않습니다.

### 사무실 관리 PC에서 SSH로 접속

사무실 관리 PC의 PowerShell이나 터미널에서 [SSH 로컬 포트 전달](https://man.openbsd.org/ssh.1)을 실행합니다. 로컬 포트는 운영 포트와 구별하려고 `15181`로 정했습니다.

```bash
ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:15181:127.0.0.1:51821 '<USER>@192.168.73.10'
```

이 창은 그대로 두고 같은 PC의 브라우저에서 `http://127.0.0.1:15181`을 엽니다. 중앙 서버에 직접 연결된 데스크톱에서는 `http://127.0.0.1:51821`을 열어도 됩니다.

1. 관리자 계정과 전용 비밀번호를 만듭니다. 새로운 설치라면 **Existing Setup → No**를 선택합니다.
2. 설치 마법사의 **Host**에는 `vpn.example.com`에 해당하는 실제 외부 주소를, **Port**에는 `51820`을 입력합니다. Host에 `http://`나 포트를 붙이지 않습니다.
3. 마법사를 마치고 로그인한 뒤 2단계 인증을 설정합니다. **관리 패널 → 인터페이스 → CIDR 변경**에서 IPv4 대역을 `10.77.40.0/24`로 설정합니다. 서버의 터널 주소는 `10.77.40.1`입니다. IPv6 입력값을 요구하면 기존 값을 유지합니다. 예시의 `DISABLE_IPV6`는 터널 구성에만 적용됩니다.
4. **관리 패널 → 후크(Hooks)**에서 초기값을 따로 기록합니다. 이 새 실습은 UFW에서 전달을 관리하므로 서버의 기본 `PostUp`·`PostDown`에 들어 있는 광범위한 전달 허용과 MASQUERADE 명령을 쌍으로 비웁니다. 나머지 후크도 비어 있는지 확인합니다. 기존 운영 서버에서는 다른 대역에 필요한 규칙까지 지우지 않습니다. 이미 적용된 후크의 규칙은 설정을 저장해도 남을 수 있으므로 8절의 명령으로 대조합니다.
5. **관리 패널 → 구성**에서 클라이언트의 기본 허용 IP를 `10.77.40.0/24`로 지정합니다. IP로 접속하는 이 실습에서는 DNS를 비우고, 별도 클라이언트 방화벽 기능은 사용하지 않습니다. 클라이언트는 5절에서 만듭니다.

| 헷갈리는 항목 | 의미 | 예시 |
|---|---|---|
| 설치 마법사의 Host / Port | 클라이언트가 연결할 VPN 진입점 | `vpn.example.com` / UDP 51820 |
| Compose의 `HOST` / `PORT` | 웹 관리 화면이 수신할 주소와 포트 | `0.0.0.0` / TCP 51821 |
| `INSECURE=true` | 웹 UI에서 HTTP 허용 | 초기에는 SSH, 운영 중에는 WireGuard 안에서만 사용 |

메뉴명은 v15 세부 버전과 표시 언어에 따라 다를 수 있습니다. [초기 설정](https://wg-easy.github.io/wg-easy/v15.5/guides/setup/)과 [웹 UI 환경변수](https://wg-easy.github.io/wg-easy/v15.5/advanced/config/optional-config/)에서 각각 확인할 수 있습니다.

[wg-easy의 설정 저장](https://github.com/wg-easy/wg-easy/blob/v15.5.0/src/server/utils/WireGuard.ts#L22-L27)은 기존 후크가 실행했던 명령까지 되돌려 주지 않습니다. 그래서 새 설치는 Host로 전환하기 전에 별도 Bridge에서 이 절차를 마칩니다. 저장한 뒤 중앙 서버에서 생성된 설정 중 주소·포트·후크만 확인합니다. 새 실습에서 의도하지 않은 명령이 남았다면 관리 화면에서 먼저 수정합니다.

```bash
sudo docker exec wg-easy grep -E '^(Address|ListenPort|PreUp|PostUp|PreDown|PostDown) *=' /etc/wireguard/wg0.conf
```

주소와 포트를 확인한 뒤에만 초기화용 컨테이너를 내립니다. 외부 볼륨은 유지됩니다. SSH 전달 창은 `Ctrl+C`로 닫습니다.

```bash
sudo docker compose -f compose.setup.yaml down
sudo docker volume inspect wg-lab-data
```

## 4. 중앙 서버에서 포워딩과 방화벽 설정

### 중앙 서버의 커널 설정 확인

운영용 컨테이너는 `network_mode: host`로 실행합니다. [Host 모드](https://docs.docker.com/engine/network/drivers/host/)에서는 호스트와 컨테이너가 네트워크를 공유하므로 커널 설정도 중앙 Ubuntu에서 관리합니다.

```bash
sysctl net.ipv4.ip_forward net.ipv4.conf.all.src_valid_mark
sudo grep -nE 'ip_forward|src_valid_mark' /etc/sysctl.conf /etc/sysctl.d/*.conf /etc/ufw/sysctl.conf
```

이미 영구 설정이 있으면 중복된 파일을 만들 필요가 없습니다. [커널 문서](https://docs.kernel.org/networking/ip-sysctl.html)에 따르면 `ip_forward` 변경 시 다른 IPv4 설정이 초기화될 수 있습니다. 기존 값을 기록하고, 새 서버에서는 `sudoedit /etc/sysctl.d/90-wireguard.conf`로 아래 두 줄을 저장합니다. 실제 적용은 전달 방화벽을 준비한 후에 합니다.

```ini
net.ipv4.ip_forward=1
net.ipv4.conf.all.src_valid_mark=1
```

`ip_forward`가 켜져야 중앙 서버가 피어 사이에서 패킷을 전달할 수 있습니다. `src_valid_mark`는 역방향 경로 검사에서 패킷 마크를 반영하는 설정입니다. [wg-easy의 라우팅 예시](https://wg-easy.github.io/wg-easy/v15.5/examples/tutorials/routed/)를 따르되, 허용할 트래픽은 UFW에서 좁게 지정합니다.

### UFW에서 서버로 들어오는 요청과 전달할 요청 구분하기

다음은 **사무실 LAN과 VPN에서 SSH를 허용하는 새 중앙 서버** 기준입니다. 기존 서버는 `sudo ufw status numbered`로 관리 접속과 DB 등 운영 서비스의 기존 규칙을 먼저 확인합니다. 방화벽을 새로 활성화할 때는 현재 관리 세션을 열어 두고 별도 콘솔에서 진행합니다.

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

일반 `ufw allow`는 이 서버가 받는 패킷에, [`ufw route allow`](https://manpages.ubuntu.com/manpages/noble/man8/ufw.8.html)는 다른 장비로 전달하는 패킷에 적용됩니다. `wg0`에서 받은 요청을 다른 피어에게 내보낼 때도 출구가 `wg0`입니다. 6번은 A와 B가 서로 새 SSH 연결을 시작하기 위한 두 줄입니다. 응답은 기본 UFW의 연결 추적으로 허용됩니다. A와 B 사이에 SSH가 필요 없다면 6번과 해당 시험은 생략합니다.

관리 포트는 **Windows 허용이 먼저, 그 외 거부가 다음**입니다. 먼저 일치하는 전체 허용이나 거부 규칙이 있으면 두 줄을 추가해도 원하는 결과가 나오지 않습니다. 기존 `22/tcp ALLOW Anywhere`나 모든 피어 사이의 전달을 허용하는 규칙도 확인합니다. 불필요한 규칙은 허용할 관리 경로를 확보한 후에만 정리합니다. 삭제할 때마다 번호가 바뀝니다.

### 방화벽을 확인한 후 IP 전달 켜기

아래 기본 정책은 새 서버 기준입니다. 이미 DB 등 다른 서비스가 있는 장비는 현재 규칙·공개 포트와 사용 중인 관리 경로를 확인하고 필요한 허용 규칙을 먼저 보존합니다. UFW가 비활성 상태라면 콘솔에서 서비스별 허용을 검토한 후 활성화합니다. 다른 방화벽으로 운영 중이면 그 방화벽에서 동등한 정책을 적용합니다.

```bash
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw default deny routed
sudo ufw enable
```

**기존 서버에서도 이 확인 단계는 필요합니다.** `show added`만으로는 작동 여부를 알 수 없습니다. UFW를 쓰는 경우 아래 결과가 `Status: active`인지, 위의 수신 및 전달 규칙과 IPv6 정책이 맞는지 확인합니다. 별도 터미널에서 LAN 주소로 새 SSH 접속도 시험합니다.

```bash
sudo ufw status verbose
sudo ufw status numbered
```

> **TCP 51821 차단을 확인하기 전에는** 5절의 `HOST=0.0.0.0` 설정으로 시작하지 않습니다. 방화벽을 준비하기 어렵다면 운영용 `HOST`를 `127.0.0.1`로 유지하고 3절의 SSH 전달로만 관리합니다. 이 경우 VPN 주소로 직접 접속하는 시험도 차단되는 것이 정상입니다.

이제 새로 작성한 파일을 적용합니다. 이미 다른 파일에서 관리한다면 해당 파일만 반영합니다. 두 값이 모두 `1`인지 확인합니다.

```bash
sudo sysctl -p /etc/sysctl.d/90-wireguard.conf
sysctl net.ipv4.ip_forward net.ipv4.conf.all.src_valid_mark
```

## 5. 운영용 wg-easy 시작과 피어 발급

### 같은 볼륨을 Host 모드로 연결

중앙 서버의 작업 디렉터리에 다음 내용을 `compose.yaml`로 저장합니다. 새 설치 예시에서는 주소와 방화벽 설명을 IPv4로 통일하기 위해 `DISABLE_IPV6`를 추가했습니다. 이미 IPv6를 사용하는 설치는 기존 설정과 IPv6 방화벽을 유지합니다.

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

`ports`, 별도 `networks`, 컨테이너용 `sysctls`는 뺐습니다. Host 모드에서 `NET_ADMIN`은 호스트의 인터페이스, 경로와 방화벽을 바꿀 수 있는 강한 권한입니다. 관리자 계정과 후크를 서버 관리 권한에 준해 보호합니다. `restart: unless-stopped`는 직접 중지한 인스턴스를 제외하고 Docker가 다시 시작될 때 컨테이너를 복구합니다.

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

| 어디를 볼까요? | 기대 결과 |
|---|---|
| `docker compose ps` | 실행 중입니다. Host 모드에서 `PORTS` 열이 비어 있어도 정상입니다. |
| `ip -4 addr show dev wg0` | 중앙 서버에 `10.77.40.1/24`가 보입니다. |
| `wg show wg0`와 `ss -lun` | UDP 51820에서 수신합니다. |
| `ss -ltn` | `0.0.0.0:51821`에서 수신합니다. 접근 제한은 4절의 UFW가 담당합니다. |

기동 직후 `health: starting`이 잠시 표시될 수 있습니다. 계속 준비 중이거나 `wg0`이 없으면 `sudo docker logs --tail 80 wg-easy`를 확인합니다. 설정 마법사가 처음부터 다시 뜬다면 신규 계정을 만들기 전에 볼륨을 대조합니다.

`HOST=0.0.0.0`은 LAN과 VPN을 포함한 모든 IPv4 주소에서 수신합니다. 네트워크에서 직접 들어오는 요청을 구분하는 것은 4절의 방화벽입니다. 중앙 서버에서 셸이나 SSH 포트 전달을 사용할 수 있는 계정은 루프백으로도 UI에 접근할 수 있으므로, SSH 계정의 권한과 UI 로그인 권한도 별도로 관리합니다.

[wg-easy는 HTTP 단독 운영의 위험을 경고합니다](https://wg-easy.github.io/wg-easy/v15.5/examples/tutorials/reverse-proxyless/). 이 실습에서는 SSH 또는 WireGuard가 암호화하는 구간 안에서만 HTTP를 사용합니다. 브라우저의 HTTPS 인증서 검증까지 필요하다면 [Caddy를 이용한 HTTPS 구성](https://wg-easy.github.io/wg-easy/v15.5/examples/tutorials/caddy/)을 참고하고 공개 범위도 함께 제한합니다.

### 피어 세 개 만들기

피어를 발급하기 전에 사무실 PC에서 `Test-NetConnection 192.168.73.10 -Port 51821`을 실행합니다. `TcpTestSucceeded`가 `False`여야 합니다. `True`라면 관리 UI의 노출부터 차단하고 4절의 규칙을 점검합니다.

그다음 3절의 SSH 전달을 다시 열고 `http://127.0.0.1:15181`에 로그인합니다. **클라이언트 추가**에서 `linux-a`, `linux-b`, `home-win`을 각각 생성합니다. 각 클라이언트를 편집해 주소를 확인한 뒤 장치별 설정 파일을 내려받습니다.

| 클라이언트 | 클라이언트 파일의 `Address` | 중앙 서버에서 해당 피어의 IPv4 `allowed ips` |
|---|---|---|
| `linux-a` | `10.77.40.2/32` | `10.77.40.2/32` |
| `linux-b` | `10.77.40.3/32` | `10.77.40.3/32` |
| `home-win` | `10.77.40.4/32` | `10.77.40.4/32` |

자동 할당된 주소가 표와 다르면 **관리 화면에서 먼저 주소를 정하고 저장한 뒤 파일을 다시 받습니다.** 클라이언트 파일의 `Address`만 바꾸면 핸드셰이크는 되더라도 중앙 서버에서 통신이 막힐 수 있습니다. 중앙 서버에서 `sudo docker exec wg-easy wg show wg0 allowed-ips`를 실행해 각 공개키 옆에 해당 장치의 `/32`가 있는지 대조합니다. 공개키가 포함된 출력은 외부에 그대로 게시하지 않습니다.

- **Allowed IPs**에는 세 클라이언트 모두 `10.77.40.0/24`를 입력합니다. 목적지가 이 대역이면 중앙 서버로 전송합니다.
- **Server Allowed IPs**는 이 구성에서 추가로 입력할 필요가 없습니다. 피어 뒤에 다른 서브넷을 연결할 때 쓰는 항목입니다. 중앙에서 세 피어에 동일한 `/24`를 반복 등록하지 않습니다. [wg-easy의 설정 생성 코드](https://github.com/wg-easy/wg-easy/blob/v15.5.0/src/server/utils/wgHelper.ts#L24-L121)가 각 피어에 개별 주소를 자동으로 추가합니다.
- **Persistent Keepalive**는 이 예시에서 `25`초로 둡니다. 유휴 시에도 NAT 매핑을 유지하는 데 도움이 됩니다. 모든 LAN 환경의 필수값은 아니며 핸드셰이크가 25초마다 갱신된다는 의미도 아닙니다.

[WireGuard의 피어 선택 방식](https://www.wireguard.com/#cryptokey-routing)에 따르면 송신 시 목적지로 피어를 고르고, 수신 시 복호화한 패킷의 출발지가 해당 피어의 허용 범위인지 확인합니다. 그래서 중앙에는 장치별 `/32`를, 클라이언트에는 상대 장비까지 포함하는 `/24`를 사용합니다. [클라이언트 설정 항목](https://wg-easy.github.io/wg-easy/v15.5/guides/clients/)에서 라우팅과 방화벽 설정의 차이를 확인할 수 있습니다.

> 파일 안의 `PrivateKey`는 해당 장치 전용입니다. `PublicKey`는 이 예시의 세 클라이언트에서 모두 중앙 서버의 공개키입니다. `PresharedKey`는 사용하는 경우 피어마다 발급된 값을 유지합니다. 아래의 꺾쇠 표시는 형식 설명용이므로 **다운로드한 파일의 키는 그대로 두고 주소와 경로만 편집**합니다. QR 코드와 설정 파일은 같은 수준으로 보호합니다. 개인키나 사전 공유키를 게시판 등에 노출했다면 해당 피어를 비활성화하고 새 키로 다시 발급합니다.

### 공유기에서 열 포트는 하나

| 규칙 | 외부 포트 | 내부 주소 | 내부 포트 | 프로토콜 |
|---|---|---|---|---|
| WireGuard | `51820` | `192.168.73.10` | `51820` | UDP |

관리 페이지의 TCP 51821, SSH의 TCP 22, DB의 TCP 5432는 외부로 포트 포워딩하지 않습니다. 집에서 관리자 페이지를 열면 TCP 51821 요청이 이미 열린 WireGuard 터널 안으로 이동합니다. 공유기에서는 바깥쪽 UDP 51820 통신만 처리하면 됩니다.

공유기 WAN이 다른 공유기나 통신사 NAT 뒤에 있다면 이 규칙만으로는 외부 패킷이 도달하지 않을 수 있습니다. DDNS가 현재 공인 주소를 가리키는지, 상위 장비에서도 수신할 수 있는지 확인합니다.

## 6. 사무실 Linux A와 B 연결

### 장치별 파일 전송과 수신 규칙

먼저 Linux A와 B 각각에 LAN으로 로그인합니다. `wg0`이나 기존 설정이 쓰이고 있다면 덮어쓰지 않습니다. 키 파일을 전송하기 전에 본인만 접근할 수 있는 임시 디렉터리를 만듭니다. 같은 이름이 있다면 기존 파일을 확인하고 새 디렉터리 이름을 정합니다.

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

사무실 관리 PC에서 장치별 파일 이름을 각각 `linux-a.conf`와 `linux-b.conf`로 맞춥니다. SSH 호스트 키 지문을 확인한 뒤 파일이 있는 디렉터리에서 실행합니다.

```powershell
scp .\linux-a.conf '<USER>@192.168.73.41:wg-import/wg0.conf'
scp .\linux-b.conf '<USER>@192.168.73.42:wg-import/wg0.conf'
```

두 Linux 모두 LAN과 VPN에서 SSH를 받도록 설정합니다. 아래 `ens18`은 **지금 로그인한 Linux의 LAN 인터페이스 이름**으로 바꿉니다. UFW가 이미 켜져 있으면 허용 규칙과 순서만 확인합니다.

```bash
sudo ufw allow in on ens18 proto tcp from 192.168.73.0/24 to any port 22
sudo ufw allow in on wg0 proto tcp from 10.77.40.0/24 to any port 22
sudo ufw show added
sudo ss -ltnp 'sport = :22'
```

UFW가 꺼진 신규 장비라면 필요한 기존 서비스도 허용한 다음 `sudo ufw default deny incoming`과 `sudo ufw enable`을 실행합니다. 새 터미널에서 LAN SSH 접속을 다시 확인합니다. 이미 `22/tcp ALLOW Anywhere`가 있으면 위 두 줄만 추가해도 기존 전체 허용은 남습니다. 새 연결이 정상인지 확인한 다음 불필요한 규칙만 정리합니다.

### Linux 전용 설정 파일 배치

각 장비에서 자기 파일을 설치합니다.

```bash
chmod 600 "$HOME/wg-import/wg0.conf"
sudo install -d -m 700 /etc/wireguard
sudo install -o root -g root -m 600 "$HOME/wg-import/wg0.conf" /etc/wireguard/wg0.conf
sudo chmod 600 /etc/wireguard/wg0.conf
sudoedit /etc/wireguard/wg0.conf
```

**Linux A**는 다음 형태입니다.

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

**Linux B**는 별도로 내려받은 파일을 기준으로 맞춥니다.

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

`[Interface]`에는 이 장치의 개인키와 터널 주소를, `[Peer]`에는 상대인 중앙 서버의 공개키와 연결 정보를 둡니다. `MTU`는 터널에서 보낼 IP 패킷의 최대 크기입니다. 1420은 예시이므로 먼저 내려받은 파일의 값을 확인합니다. PSK를 발급하지 않은 경우 양쪽에서 `PresharedKey`를 생략합니다.

두 서버는 중앙 서버와 같은 LAN에 있습니다. 다운로드한 설정에 공인 주소가 들어 있어도 두 Linux에서는 `Endpoint`를 중앙 서버의 **LAN 주소**로 바꿉니다. 그러면 공유기가 내부 요청을 공인 주소로 받았다가 다시 내부로 돌려주는 NAT 루프백 기능에 의존하지 않습니다.

이 실습에서는 기존 DNS를 유지하기 위해 `DNS =` 줄을 뺍니다. [Linux의 wg-quick](https://man7.org/linux/man-pages/man8/wg-quick.8.html)은 이 줄이 있으면 `resolvconf`를 호출합니다. 내부 DNS가 필요하다면 먼저 해당 DNS 서버로 향하는 경로와 시스템의 DNS 관리 방식을 확인합니다.

### 시작하고 실제 경로 확인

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

- `enable`은 부팅 시 자동 시작을 등록하고 `start`는 지금 터널을 올립니다. `wg show`는 여러 터널을 표시할 수 있으므로 `wg0` 항목을 봅니다.
- 설정 권한은 `root root 600`, 서비스는 `enabled`와 `active`가 기대값입니다. `active (exited)`도 정상일 수 있습니다.
- `192.168.73.10`으로 향하는 **터널 바깥 UDP 경로**는 물리 LAN 인터페이스를 사용해야 합니다.
- `10.77.40.4`로 향하는 **터널 안쪽 응답 경로**는 `dev wg0`을 사용해야 합니다.
- `latest handshake`와 양방향 `transfer`를 확인합니다. ICMP가 차단된 환경은 SSH로도 테스트합니다.

이미 실행 중인 터널의 파일을 수정했다면 LAN 세션에서 `sudo systemctl restart wg-quick@wg0`로 다시 적용합니다. 적용 후 `~/wg-import`의 임시 파일과 관리 PC의 다운로드 사본은 안전하게 정리합니다.

### Linux A와 B 사이의 SSH 확인

A에서는 B의 VPN 주소로, B에서는 A의 VPN 주소로 로그인합니다. 각 결과의 첫 번째 값은 요청한 장치의 VPN 주소여야 합니다. LAN 주소로 접속하면 중앙 서버의 전달 규칙을 검증할 수 없습니다.

```bash
# Linux A에서 실행
ssh '<USER>@10.77.40.3' 'printenv SSH_CONNECTION'

# Linux B에서 실행
ssh '<USER>@10.77.40.2' 'printenv SSH_CONNECTION'
```

## 7. 집 Windows에서 터널 가져오기

[WireGuard for Windows](https://www.wireguard.com/install/)를 설치하고 Windows 전용 설정 파일을 안전하게 옮깁니다. **터널 추가 → 파일에서 터널 가져오기 → 편집**으로 이동합니다.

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

Windows는 사무실 밖에 있으므로 `Endpoint`에 사무실의 공인 주소나 DDNS 이름을 씁니다. 집과 사무실의 LAN 대역이 겹치면 사무실의 LAN 주소를 직접 사용했을 때 같은 숫자의 집 공유기나 집 장비에 연결될 수 있습니다.

`AllowedIPs`에 기본 경로인 `0.0.0.0/0`이나 `::/0`이 남아 있으면 일반 인터넷까지 VPN으로 향할 수 있습니다. [Windows의 터널 서비스](https://github.com/WireGuard/wireguard-windows/blob/master/docs/netquirk.md)는 이 항목을 바탕으로 경로를 추가합니다. 여기서는 VPN 대역 하나만 남깁니다.

### VPN을 켠 상태에서 확인

터널을 활성화하고 **최근 핸드셰이크**와 **전송**을 확인합니다. 문제가 생기면 **로그** 탭에서 오류 시각을 확인합니다. 다음은 PowerShell에서 실행합니다. 브라우저 접속을 시험하기 전에 초기 설정용 SSH 전달 창은 닫아 둡니다.

```powershell
ipconfig
route print
Get-NetRoute -DestinationPrefix '10.77.40.0/24'
Test-NetConnection 10.77.40.1 -Port 22
Test-NetConnection 10.77.40.1 -Port 51821 -InformationLevel Detailed
Test-NetConnection 10.77.40.2 -Port 22 -InformationLevel Detailed
Test-NetConnection 10.77.40.3 -Port 22 -InformationLevel Detailed
```

상세 결과에서 `InterfaceAlias`는 WireGuard 터널 이름, `SourceAddress`는 `10.77.40.4`, `TcpTestSucceeded`는 `True`인지 확인합니다. 브라우저에서 `http://10.77.40.1:51821`을 열고 실제 관리자 로그인을 확인합니다.

**TCP 연결이 성공했어도 SSH 인증이 끝난 것은 아닙니다.** 각 서버에서 호스트 키 지문을 별도로 확인한 다음 아래 명령을 차례로 실행합니다. 로그인과 원격 명령 실행이 성공하면 장비 이름과 SSH가 관찰한 주소가 출력됩니다.

```powershell
ssh '<USER>@10.77.40.1' 'hostname && printenv SSH_CONNECTION'
ssh '<USER>@10.77.40.2' 'hostname && printenv SSH_CONNECTION'
ssh '<USER>@10.77.40.3' 'hostname && printenv SSH_CONNECTION'
```

예를 들어 Linux A의 `SSH_CONNECTION`은 다음과 같은 형태입니다.

```text
10.77.40.4 49152 10.77.40.2 22
```

첫 번째 주소는 접속한 Windows, 세 번째 주소는 Linux A입니다. 두 번째 값은 임시 출발지 포트라 매번 달라질 수 있습니다. 이 결과를 보면 터널을 통과한 원본 주소가 목적지까지 보존됐는지 알 수 있습니다. `ssh`를 찾지 못했다면 Windows의 선택적 기능에서 OpenSSH 클라이언트를 설치합니다.

관리자 PowerShell에서는 [Windows 터널 서비스와 진단 로그](https://github.com/WireGuard/wireguard-windows/blob/master/docs/enterprise.md)도 확인할 수 있습니다.

```powershell
Get-Service -Name 'WireGuardTunnel$*' | Select-Object Name, Status, StartType
& "$env:ProgramFiles\WireGuard\wg.exe" show
& "$env:ProgramFiles\WireGuard\wireguard.exe" /dumplog | Select-Object -Last 30
```

Windows가 관리 화면에 접속할 수 있는 상태에서 Linux A와 B에서도 아래 명령을 실행합니다. 두 장비의 연결은 실패해야 합니다. TCP 연결이 성공한다면 관리 화면 허용 범위나 앞선 방화벽 규칙을 다시 확인합니다.

```bash
nc -vz -w 5 10.77.40.1 51821
```

### VPN을 끈 상태에서 확인

같은 브라우저에 이미 표시된 화면 대신 새 TCP 연결을 시험합니다. **사무실과 집에서 같은 주소를 검사하면 차단 여부를 잘못 판단할 수 있습니다.**

| 시험 위치 | WireGuard | 검사할 목적지 | 기대 결과 |
|---|---|---|---|
| 집 또는 모바일 핫스팟 | 켬 | `10.77.40.1:51821` | 관리자 로그인 화면 열림 |
| 집 또는 모바일 핫스팟 | 켬 | VPN 주소 세 개의 TCP 22 | 각각 SSH 로그인 |
| 사무실 LAN | 끔 | `192.168.73.10:51821` | 접속 불가 |
| 사무실 LAN | 끔 | 세 서버의 **LAN 주소**와 TCP 22 | 이 글의 정책에서는 SSH 허용 |
| 집 또는 모바일 핫스팟 | 끔 | 사무실 **공인 주소**의 TCP 51821 | 접속 불가 |
| 집 또는 모바일 핫스팟 | 끔 | 사무실 공인 주소의 TCP 22 | 별도 SSH 공개가 없다면 접속 불가 |

사무실 LAN에서 VPN을 끄고 실행합니다.

```powershell
Test-NetConnection 192.168.73.10 -Port 51821
Test-NetConnection 192.168.73.10 -Port 22
Test-NetConnection 192.168.73.41 -Port 22
Test-NetConnection 192.168.73.42 -Port 22
```

집이나 모바일 핫스팟에서 VPN을 끄고 실행합니다. 도메인은 사용 중인 외부 주소로 교체합니다.

```powershell
Test-NetConnection vpn.example.com -Port 51821
Test-NetConnection vpn.example.com -Port 22
Test-NetConnection vpn.example.com -Port 5432
```

VPN을 끈 상태에서 VPN 전용 주소에 연결되지 않는 현상은 터널 경로가 사라졌다는 의미일 수 있습니다. LAN과 외부 공개 여부는 위처럼 각각 도달 가능한 주소로 확인합니다. [Test-NetConnection의 `-Port`](https://learn.microsoft.com/en-us/powershell/module/nettcpip/test-netconnection)는 TCP 검사입니다. UDP 51820은 외부에서 터널을 켜고 양쪽의 핸드셰이크와 실제 데이터 전송으로 검증합니다.

## 8. 중앙 서버만 접속될 때 패킷을 따라가는 법

집 PC에서 Linux A로 접속할 때 실제 SSH 패킷의 출발지와 목적지는 `10.77.40.4 → 10.77.40.2`입니다. 외부의 UDP 터널은 중앙 서버에서 끝납니다. 중앙 서버는 안쪽 패킷의 목적지를 보고 Linux A와 맺은 터널로 다시 보냅니다.

[![중앙 서버가 wg0에서 패킷을 받아 출발지 주소를 유지한 채 Linux A로 전달합니다.](/assets/images/wireguard/peers.svg)](/assets/images/wireguard/peers.svg)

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

이 흐름을 알고 나면 설정을 여러 개 바꾸기 전에 **같은 접속 시도 한 건이 어디까지 갔는지** 확인할 수 있습니다.

### 8.1. wg0.conf does not exist

Linux에서 `wg-quick@wg0`가 시작되자마자 설정 파일을 찾지 못하고 종료됩니다. 서비스 인스턴스 이름 `wg0`은 `/etc/wireguard/wg0.conf`에 대응합니다. 내려받은 파일명이나 숨은 `.txt` 확장자가 남아 있는지 확인합니다.

```bash
sudo journalctl -u wg-quick@wg0 -b -n 40 --no-pager
sudo ls -lb /etc/wireguard
sudo stat -c '%U %G %a %n' /etc/wireguard/wg0.conf
```

6절에 따라 그 장치에 발급한 파일을 설치합니다. `sudo systemctl start wg-quick@wg0` 후 `ip addr show wg0`에서 해당 주소가 보이는지 확인합니다.

### 8.2. resolvconf: command not found

`wg0`이 생겼다가 사라지고 로그에 `resolvconf: command not found`가 남는다면, 설정 파일의 `DNS`를 처리할 프로그램이 없을 수 있습니다.

```bash
sudo grep -iE '^[[:space:]]*DNS[[:space:]]*=' /etc/wireguard/wg0.conf
command -v resolvconf
systemctl is-active systemd-resolved
sudo journalctl -u wg-quick@wg0 -b -n 30 --no-pager
```

이 예시에서는 `DNS =` 줄을 제거했습니다. `resolvconf` 기반 장비라면 패키지 전환이 DNS 전체에 미치는 영향을 확인한 뒤 `sudo apt install resolvconf`로 준비할 수 있습니다. `systemd-resolved`를 사용하는 장비에 내부 이름 해석이 필요하다면 [Ubuntu의 분할 DNS 예시](https://ubuntu.com/server/docs/how-to/wireguard-vpn/common-tasks/)에 따라 `resolvectl`을 쓰는 방법도 있습니다.

LAN 세션에서 `sudo systemctl restart wg-quick@wg0`로 다시 올린 뒤 `systemctl is-active wg-quick@wg0`와 기존 도메인 조회가 모두 정상인지 확인합니다. 내부 DNS를 따로 지정했다면 `resolvectl status wg0`에서 서버와 도메인도 확인합니다.

### 8.3. 트래픽을 보내도 핸드셰이크가 없습니다

터널을 켜고 SSH를 시도해도 최근 핸드셰이크가 없다면 먼저 UDP가 중앙 서버에 도착하는지 살펴봅니다. 주소나 키가 잘못됐거나 공유기·방화벽에서 UDP를 막았을 수 있습니다.

```bash
sudo docker exec wg-easy wg show wg0 listen-port
sudo docker exec wg-easy wg show wg0 latest-handshakes
sudo ufw status verbose
sudo tcpdump -nni ens18 'udp and port 51820'
```

캡처를 시작한 뒤 집 Windows에서 한 번 접속합니다. 사무실 Linux의 패킷도 잡히므로 출발지와 시각을 대조합니다. 요청이 안 보이면 외부 DNS와 UDP 포트 전달을 확인합니다. 요청만 보이면 수신 포트와 UFW, 서버에 등록한 클라이언트 공개키 및 PSK 쌍을 확인합니다. 응답까지 보이면 돌아가는 경로를 점검합니다.

수정 후 `wg show wg0`에서 해당 피어의 최근 핸드셰이크와 양방향 `transfer` 증가를 확인합니다. `latest-handshakes`에서 `0`은 아직 성공한 기록이 없다는 뜻입니다. 유휴 피어는 [Keepalive](https://www.wireguard.com/quickstart/#nat-and-firewall-traversal-persistence)와 핸드셰이크의 주기가 다르므로 마지막 시각만 보고 판단하지 않습니다.

### 8.4. 중앙 서버에만 SSH 접속이 됩니다

Windows에서 `10.77.40.1`은 되는데 `10.77.40.2`는 시간 초과된다면 중앙의 전달 정책과 Linux A의 수신 정책, 응답 경로를 차례로 확인합니다. `tcpdump`는 터널 안의 복호화된 패킷도 볼 수 있으므로 필요한 호스트와 포트로 필터를 제한하고 원본을 공유하지 않습니다.

**중앙 서버**에서 경로와 방화벽을 확인한 후 패킷을 관찰합니다.

```bash
sysctl net.ipv4.ip_forward
sudo docker exec wg-easy wg show wg0
ip route get 10.77.40.2 from 10.77.40.4 iif wg0
sudo ufw status numbered
sudo iptables -nvL ufw-user-forward --line-numbers
sudo tcpdump --immediate-mode -l -nni any 'host 10.77.40.2 and tcp port 22'
```

**Linux A**에서도 다른 터미널을 열어 확인합니다.

```bash
sudo wg show wg0
ip route get 10.77.40.4
sudo ss -ltnp 'sport = :22'
sudo tcpdump --immediate-mode -l -nni wg0 'host 10.77.40.4 and tcp port 22'
```

두 캡처에 `listening on`이 보이면 **Windows**에서 한 번만 접속합니다. 시험 후 캡처를 `Ctrl+C`로 종료합니다.

```powershell
ssh -v -o ConnectTimeout=30 '<USER>@10.77.40.2'
```

| 관찰 결과 | 다음에 확인할 항목 |
|---|---|
| 중앙 `wg0 In`에 요청이 없음 | Windows의 VPN 주소·경로, 외부 Endpoint, UDP 전달, 최근 핸드셰이크 |
| 중앙에 `In`만 보이고 `Out`은 없음 | 중앙 `ip_forward`, 목적지 경로, `wg0 → wg0` 전달 규칙과 카운터 |
| 중앙에 `In`과 `Out`이 보이지만 Linux A에 요청이 없음 | 중앙의 Linux A 피어 `/32`, 양쪽 핸드셰이크·송수신 증분, Linux A의 `AllowedIPs`와 LAN Endpoint |
| Linux A에 SYN이 도착하지만 응답이 없음 | Linux A의 UFW, SSH 수신 주소, Windows 쪽으로 돌아가는 `dev wg0` 경로 |
| Windows에 `Connection established`가 나온 뒤 끊김 | 목적지 SSH 로그와 인증 전 접근 정책 |

중앙에서 `wg0 Out`이 보이면 커널이 그 인터페이스로 전달을 시도한 것입니다. 상대 피어가 복호화해 받았는지는 목적지에서도 확인합니다. Linux A의 `AllowedIPs`가 `10.77.40.1/32`뿐이면 중앙 서버의 요청은 받을 수 있어도 Windows의 출발지 `10.77.40.4`가 빠집니다.

끊긴 지점에 따라 4절의 전달 규칙과 6절의 수신 규칙, 양쪽의 허용 IP 중 빠진 부분만 수정합니다. 같은 요청을 다시 보내 Linux A에서 SYN과 SYN-ACK를 확인하고 7절의 `SSH_CONNECTION`으로 주소까지 대조합니다.

### 8.5. SSH banner exchange timeout

이번 구축에서는 짧은 제한 시간으로 시험했을 때 `Connection timed out during banner exchange`가 나왔습니다. TCP가 연결된 뒤 SSH 서버가 보내는 첫 버전 문자열이 늦거나 전달되지 않은 상황입니다. 포트만 열려 있는 다른 서비스나 서버의 처리 지연도 원인 후보입니다.

```powershell
# Windows
ssh -vvv -o ConnectTimeout=30 '<USER>@10.77.40.2'
```

```bash
# Linux A
sudo ss -lntp 'sport = :22'
sudo journalctl -u ssh.service -u ssh.socket --since '5 minutes ago' --no-pager
```

22번 포트의 수신 프로세스를 확인하고, 서버에서 초기 데이터를 보냈다면 8.4절의 두 캡처로 응답이 사라진 구간을 찾습니다. 문제를 고친 뒤 `ssh -vvv`에서 `Remote protocol version`과 키 교환이 이어지는지 봅니다. 여기서는 시간을 늘리자 `Connection established` 다음에 `Connection reset`이 보였습니다.

### 8.6. SSH Connection reset

연결이 강제로 닫혀도 이 메시지만으로는 어느 쪽이 끊었는지 알 수 없습니다. 서버의 인증 전 접근 제한, [MaxStartups](https://man.openbsd.org/sshd_config#MaxStartups) 제한, 중간 필터의 거부가 가능한 원인입니다. 접속 시각에 Linux A에서 다음을 확인합니다.

```bash
sudo sshd -t
sudo sshd -T | grep -Ei 'maxstartups|allowusers|denyusers|pubkeyauthentication'
sudo journalctl -u ssh.service -u ssh.socket --since '5 minutes ago' --no-pager
sudo tcpdump -nni wg0 'host 10.77.40.4 and tcp port 22 and (tcp[tcpflags] & tcp-rst != 0)'
```

로그와 패킷으로 확인한 정책만 수정합니다. `sshd_config`를 변경한다면 원본과 콘솔을 확보하고 `sudo sshd -t`가 성공한 뒤 `sudo systemctl reload ssh.service`로 반영합니다. 새 세션에서 키 인증과 원격 명령 실행까지 확인합니다. 이번에는 같은 시각에 다음 거부 로그가 남았습니다.

### 8.7. refused connect from 10.77.40.4

목적지 SSH가 집 PC 주소를 거부했습니다. TCP Wrappers를 사용하는 빌드라면 허용 주소의 표기와 거부 목록을 함께 확인해야 합니다.

```bash
sudo journalctl -b --since '5 minutes ago' | grep -i 'refused connect'
ldd /usr/sbin/sshd | grep libwrap
apt-cache depends openssh-server | grep libwrap
sudo grep -nEv '^[[:space:]]*(#|$)' /etc/hosts.allow /etc/hosts.deny
```

아래는 당시 로그와 규칙을 이 글의 예시 주소로 바꾼 것입니다.

```text
sshd: refused connect from 10.77.40.4 (10.77.40.4)

/etc/hosts.allow
sshd: 192.168.73.
sshd: 10.77.40.0

/etc/hosts.deny
ALL: ALL
```

`192.168.73.`은 마지막 점 때문에 해당 접두사와 일치합니다. 반면 `10.77.40.0`은 주소 하나만 가리킵니다. 집 PC의 주소 `10.77.40.4`는 허용 목록에 없어서 기존 전체 거부 규칙에 걸렸습니다.

**TCP Wrappers를 사용하는 SSH 패키지에서만** 아래 교정이 유효합니다. [상위 OpenSSH는 6.7에서 libwrap 지원을 제거](https://www.openssh.org/txt/release-6.7)했으므로 배포판 패키지와 로그를 확인합니다. 해당 정책이 없는 새 서버에서는 이 파일이나 전체 거부 규칙을 새로 만들 필요가 없습니다.

```bash
sudo cp -a /etc/hosts.allow "/etc/hosts.allow.bak.$(date +%Y%m%d-%H%M%S)"
sudoedit /etc/hosts.allow
```

기존 관리 경로와 다른 서비스 항목을 보존하고 해당 SSH 규칙을 고칩니다. 아래는 Linux A에서 사무실 LAN, 집 Windows, Linux B만 허용하는 예시입니다.

```text
sshd: 192.168.73.0/255.255.255.0
sshd: 10.77.40.4, 10.77.40.3
```

Linux B에 같은 정책을 적용하려면 마지막 주소를 Linux A의 `10.77.40.2`로 바꿉니다. 정책상 VPN 전체를 허용할 때의 표기는 `sshd: 10.77.40.0/255.255.255.0`입니다.

[hosts_access 매뉴얼](https://manpages.ubuntu.com/manpages/noble/man5/hosts_access.5.html)에 따르면 허용 목록을 먼저 확인하고, 일치하지 않으면 거부 목록을 봅니다. 두 목록에 모두 해당하지 않으면 기본적으로 허용합니다. 기존 `hosts.deny`를 유지한 채 새 연결을 열고 거부 로그가 사라졌는지 확인합니다. 이후 `Permission denied`가 뜨면 계정과 SSH 인증키를 확인할 단계입니다.

### 8.8. NAT 이후 로그에 Docker 주소만 찍힙니다

처음 Bridge 구성에서는 중앙 호스트의 SSH 로그에 VPN 클라이언트 대신 컨테이너의 주소가 보였습니다. 컨테이너에서 바깥으로 나가는 패킷에 `MASQUERADE`가 적용되면 이런 현상이 생깁니다.

| 구분 | Docker Bridge | Docker Host |
|---|---|---|
| `wg0`이 있는 위치 | 컨테이너 네트워크 안 | 호스트와 공유 |
| 컨테이너 전용 IP | 별도로 할당 | 별도 할당 없음 |
| 호스트의 `wg0` 규칙으로 피어 간 트래픽 제어 | 컨테이너 안에서 끝나는 경로에는 적용되지 않음 | 호스트에서 검사 가능 |
| 출발지 IP 보존 여부 | 일치하는 NAT 규칙에 따라 결정 | 일치하는 NAT 규칙에 따라 결정 |

예를 들어 컨테이너 주소를 `172.29.73.2`라고 가정합니다. `wg0`에서 넘어온 요청이 컨테이너의 `-o eth0 -j MASQUERADE` 규칙과 일치하면 출발지 `10.77.40.4`가 `172.29.73.2`로 바뀝니다. 호스트 SSH에서는 이 주소가 보이고, 다른 LAN 서버까지 가면 [Docker Bridge의 기본 NAT](https://docs.docker.com/engine/network/drivers/bridge/)를 거치면서 호스트 LAN 주소로 다시 바뀔 수도 있습니다. `wg0 → wg0`은 출구가 `eth0`인 규칙에 해당하지 않습니다.

컨테이너의 `ipv4_address`를 Windows의 VPN 주소로 바꾸면 두 주소의 역할이 섞입니다. 원본 주소가 필요한 경우 실제 경로와 NAT 규칙을 함께 확인합니다.

```bash
sudo iptables -V
sudo iptables -nvL FORWARD --line-numbers
sudo iptables -t nat -nvL POSTROUTING
sudo docker exec wg-easy iptables -V
sudo docker exec wg-easy iptables -t nat -nvL POSTROUTING
```

`iptables-legacy tables present` 경고가 있으면 `sudo iptables-legacy -nvL FORWARD`와 `sudo iptables-legacy -t nat -nvL POSTROUTING`도 대조합니다. 같은 호스트에서도 `iptables-nft`와 `iptables-legacy`가 보여 주는 규칙은 다를 수 있습니다. 다른 Docker 서비스의 방화벽까지 지우지 말고, 문제가 발생한 경로와 일치하는 규칙을 관리하는 곳에서 수정합니다.

[wg-easy 15.5.0 이미지](https://github.com/wg-easy/wg-easy/blob/v15.5.0/Dockerfile#L53-L69)는 `iptables-legacy`를 기본으로 선택합니다. 호스트가 `iptables-nft`를 쓴다면 양쪽의 규칙을 확인합니다. Docker의 [iptables 백엔드](https://docs.docker.com/engine/network/firewall-iptables/)에서 공개 포트는 `DOCKER-USER`에 도착할 때 이미 목적지 변환을 거쳤을 수 있습니다. [Docker 자체의 nftables 백엔드](https://docs.docker.com/engine/network/firewall-nftables/)는 이 체인을 만들지 않습니다.

Bridge는 네트워크 격리가 필요한 경우에 유용합니다. 운영용 Bridge라면 3절의 초기화용 파일에 UDP 51820 게시와 컨테이너 내부의 전달·관리 화면 차단 정책을 따로 구성해야 합니다. 호스트 SSH는 호스트 LAN 주소로 접속합니다. 이 글처럼 호스트에서 VPN 주소와 UFW를 함께 관리하려면 3~5절의 Host 구성으로 전환한 뒤 새 SSH 세션의 `SSH_CONNECTION`에 `10.77.40.4`가 나타나는지 확인합니다.

### 8.9. Windows는 연결되는데 Linux만 실패합니다

외부 Windows가 연결되더라도 사무실 Linux의 경로와 키는 별개입니다. 공인 주소가 그대로 남아 있거나, VPN 대역과 LAN 경로가 겹치거나, 두 장비에 같은 파일을 배포했는지 확인합니다.

```bash
sudo systemctl status wg-quick@wg0 --no-pager
sudo wg show wg0
ip -4 rule show
ip route get 192.168.73.10
ip route get 10.77.40.4
```

인터페이스가 없다면 8.1~8.2절을 확인합니다. 두 Linux의 `Endpoint`는 LAN 주소로 맞추고, 중복된 키는 장치별로 새로 발급합니다. 수정한 터널을 LAN에서 재시작한 뒤 Windows와 두 Linux를 동시에 연결합니다. 중앙 서버에서 서로 다른 세 피어의 송수신량이 늘고 각각 SSH 접속이 되는지 확인합니다.

## 9. 선택 사항 — 중앙 서버의 PostgreSQL에 연결하기

여기까지가 VPN과 SSH 구성입니다. 이 절은 **중앙 Ubuntu에 PostgreSQL이 직접 설치된 경우** 적용할 수 있는 확장 예시입니다. SSH와 웹 UI가 동작한다고 TCP 5432까지 허용되는 것은 아닙니다.

### 중앙 서버의 DB는 INPUT에서 처리됩니다

[![사무실 PC는 중앙 서버의 LAN 주소로, 집 Windows는 VPN 주소로 같은 PostgreSQL 서비스에 접속합니다. 두 요청 모두 중앙 서버의 INPUT으로 들어옵니다.](/assets/images/wireguard/lan.svg)](/assets/images/wireguard/lan.svg)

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

두 경로 모두 목적지가 중앙 서버이므로 `ufw allow`를 사용합니다. 아래 예시는 VPN에서 집 Windows 한 대만 허용하고 LAN에서 쓰던 정책은 유지합니다. 먼저 수신 주소와 기존 접속 규칙을 확인합니다. 명령의 `postgres`는 Ubuntu 패키지의 기본 DB 관리용 시스템 계정을 가리킵니다.

```bash
sudo ufw status numbered
sudo ss -ltnp 'sport = :5432'
sudo -u postgres psql -c 'SHOW listen_addresses'
sudo -u postgres psql -c 'SHOW config_file'
sudo -u postgres psql -c 'SHOW hba_file'
sudo -u postgres psql -c 'SHOW ssl'
```

기존에 `5432/tcp DENY Anywhere`가 있다면 허용 규칙이 그 **앞**에 와야 합니다. 아래는 기존 규칙을 확인한 후 해당 Windows 한 대의 허용을 앞에 넣는 예시입니다.

```bash
sudo ufw prepend allow in on wg0 proto tcp from 10.77.40.4 to 10.77.40.1 port 5432
sudo ufw status numbered
```

`prepend`는 기존 규칙보다 앞에 추가합니다. 정책상 이 예외를 허용해도 되는지 확인하고, 다른 VPN 장치까지 허용하는 기존 규칙이 남아 있는지도 살핍니다. 그림의 사무실 관리 PC에도 새로 권한을 줄 경우에만 아래 한 줄과 해당 DB 인증 규칙을 추가합니다.

```bash
sudo ufw prepend allow in on ens18 proto tcp from 192.168.73.50 to 192.168.73.10 port 5432
```

`postgresql.conf`와 `pg_hba.conf`는 변경 전에 백업합니다. PostgreSQL이 이미 VPN 주소에서 수신 중이라면 바인딩을 변경할 필요가 없습니다. 루프백이나 LAN에서만 수신한다면 기존 주소를 유지하고 `postgresql.conf`의 `listen_addresses`에 VPN 주소를 추가할 수 있습니다.

```ini
listen_addresses = 'localhost,192.168.73.10,10.77.40.1'
```

[`listen_addresses` 변경](https://www.postgresql.org/docs/current/runtime-config-connection.html)에는 DB 재시작이 필요합니다. 부팅 때 DB가 `wg0`보다 먼저 시작하면 VPN 주소 바인딩이 빠질 수 있으므로 재부팅 후 `ss`로 다시 확인합니다. 서비스 중단이나 시작 순서 변경을 피하려면 아래 SSH 전달 방식도 유용합니다.

TLS와 SCRAM이 준비된 경우 `pg_hba.conf`에서 대상 DB와 역할을 지정합니다. 아래 `<DB_NAME>`과 `<DB_ROLE>`은 허용할 데이터베이스와 역할 이름입니다. [처음 일치한 인증 규칙](https://www.postgresql.org/docs/current/auth-pg-hba-conf.html)이 적용되므로 기존 규칙과 순서를 확인합니다.

```text
hostssl  <DB_NAME>  <DB_ROLE>  10.77.40.4/32  scram-sha-256
# 사무실 관리 PC에도 권한을 줄 때만 다음 줄의 주석을 해제합니다.
# hostssl  <DB_NAME>  <DB_ROLE>  192.168.73.50/32  scram-sha-256
```

인증 규칙만 바꾸었다면 DB 관리 세션에서 `SELECT pg_reload_conf();`로 다시 읽습니다. Windows에 `psql`과 신뢰할 CA 인증서가 준비됐다면 아래처럼 시험합니다. `hostaddr`는 접속할 VPN 주소이고 `host`는 [인증서 검증](https://www.postgresql.org/docs/current/libpq-ssl.html)에 사용할 이름입니다. 암호는 명령줄에 쓰지 않습니다.

```powershell
Test-NetConnection 10.77.40.1 -Port 5432
psql 'host=<DB_TLS_NAME> hostaddr=10.77.40.1 port=5432 dbname=<DB_NAME> user=<DB_ROLE> sslmode=verify-full'
```

직접 연결한 세션에서 아래 쿼리를 실행합니다.

```sql
SELECT inet_client_addr() AS client_ip, inet_server_addr() AS server_ip;
```

원본 주소가 보존됐다면 클라이언트는 `10.77.40.4`, 서버는 `10.77.40.1`로 보입니다. [PostgreSQL 연결 정보 함수](https://www.postgresql.org/docs/current/functions-info.html)로 DB가 실제로 본 주소를 확인하는 방법입니다.

### 로컬 DB에 SSH로 포트 전달하기

**가끔 관리할 때만 DB가 필요하다면** 위의 DB 포트 개방 대신, 중앙 서버의 로컬 DB에 대한 권한과 SSH 포트 전달이 허용된 경우 다음 명령을 사용할 수 있습니다.

```powershell
ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:15432:127.0.0.1:5432 '<USER>@10.77.40.1'
```

이때는 Windows DB 도구에서 `127.0.0.1:15432`로 접속합니다. DB가 보는 출발지는 중앙 서버의 루프백입니다. Docker Bridge로 DB를 공개했다면 [Docker와 UFW의 패킷 처리 순서](https://docs.docker.com/engine/network/packet-filtering-firewalls/#docker-and-ufw)가 다르므로 호스트용 규칙만으로 보호된다고 가정하면 안 됩니다.

### VPN에 가입하지 않은 LAN 장비까지 연결하려면

여기까지 사용한 세 서버에는 모두 VPN 주소가 있어 LAN으로 가는 별도 경로가 필요 없었습니다. 이번에는 **별도 LAN 장비** `192.168.73.30`에 있는 HTTPS 서비스 하나를 집 Windows에 추가로 허용한다고 가정합니다. 이때부터는 중앙 서버의 `FORWARD`를 거칩니다.

1. Windows 피어의 `AllowedIPs`에 이 장비 하나만 추가해 `10.77.40.0/24, 192.168.73.30/32`로 만듭니다. 중앙 서버의 피어별 `/32`는 유지합니다. 새 설정을 Windows에도 반영합니다.
2. 중앙 서버에서 `wg0 → ens18` 전달을, 목적지에서 Windows의 원래 VPN 주소를 허용합니다.
3. LAN 장비가 VPN 대역으로 응답할 때 중앙 서버를 거치도록 경로를 설정합니다.

```bash
# 중앙 서버
sudo ufw route allow in on wg0 out on ens18 proto tcp from 10.77.40.4 to 192.168.73.30 port 443

# 별도 LAN 장비에서 실행합니다. 이 장비의 LAN 카드도 ens18인 예시입니다.
sudo ufw allow in on ens18 proto tcp from 10.77.40.4 to 192.168.73.30 port 443
ip route get 10.77.40.4
# 기존에 올바른 경로가 없다면 임시 경로를 추가합니다.
sudo ip route add 10.77.40.0/24 via 192.168.73.10 dev ens18
ip route get 10.77.40.4
```

검사 결과 `via 192.168.73.10`이 보이고 Windows에서 `Test-NetConnection 192.168.73.30 -Port 443`이 성공해야 합니다. 임시 경로는 재부팅 후 사라지므로 유지하려면 기존 Netplan 설정을 백업하고 `routes`에 같은 목적지와 다음 홉을 반영합니다. 콘솔에서 [`netplan try`](https://netplan.readthedocs.io/en/stable/netplan-try/)로 연결을 검증합니다.

여러 장비가 같은 공유기를 기본 게이트웨이로 쓴다면 개별 경로 대신 [공유기에 VPN 대역의 정적 경로](https://wg-easy.github.io/wg-easy/v15.5/examples/tutorials/routed/)를 설정할 수 있습니다. 목적지는 `10.77.40.0/24`, 다음 홉은 `192.168.73.10`입니다. 요청은 중앙 서버에서 바로 가지만 응답은 공유기를 거칠 수 있습니다. 이런 비대칭 경로에서 상태 기반 방화벽이 응답만 보고 차단하면 목적지에 직접 경로를 넣어 두 경로의 차이를 비교합니다.

반환 경로를 바꾸기 어려우면 LAN 출구에서 해당 흐름에만 MASQUERADE를 적용하는 선택지도 있습니다. 그러면 LAN 장비에는 중앙 서버의 `192.168.73.10`이 출발지로 보이므로 목적지의 수신 정책도 그에 맞춰야 합니다. 장치별 권한은 NAT 전에 중앙 서버에서 검사합니다.

## 10. 재부팅 후 자동 시작과 백업

### 중앙 서버와 Linux 클라이언트는 관리 주체가 다릅니다

중앙 서버에서 `systemctl is-enabled docker`를 실행했더니 `not-found`가 나왔습니다. 그런데 `sudo docker ps`에는 컨테이너가 모두 실행 중이었습니다. 실행 중인 `dockerd` 경로와 서비스 이름을 확인해 보니 이 서버는 Snap Docker를 사용하고 있었습니다.

**중앙 서버에서** 설치 방식에 맞는 항목을 확인합니다.

```bash
# Snap Docker
snap services docker
systemctl is-enabled snap.docker.dockerd.service
systemctl is-active snap.docker.dockerd.service
```

일반 Docker Engine을 설치했다면 위 명령 대신 `systemctl is-enabled docker.service`와 `systemctl is-active docker.service`를 사용합니다. 설치 경로는 [Snap 서비스 관리](https://snapcraft.io/docs/how-to-guides/manage-snaps/control-services/)와 [Canonical Docker Snap](https://github.com/canonical/docker-snap)에서 확인할 수 있습니다.

```bash
# 중앙 서버 공통
sudo docker inspect wg-easy | python3 -c 'import json,sys; print(json.load(sys.stdin)[0]["HostConfig"]["RestartPolicy"]["Name"])'
sudo docker ps --filter name=wg-easy
ip -4 addr show dev wg0
sysctl net.ipv4.ip_forward
sudo docker exec wg-easy wg show wg0
```

[`restart: unless-stopped`](https://docs.docker.com/engine/containers/start-containers-automatically/)는 Docker가 시작될 때 컨테이너의 복구를 담당합니다. 관리자가 직접 멈춘 상태라면 재부팅해도 그대로 남을 수 있습니다. Host 모드에서 `wg show`만 실행하면 다른 WireGuard 인터페이스도 나타날 수 있으므로 `wg show wg0`로 한정합니다.

**Linux A와 B에서 각각** 다음을 실행합니다.

```bash
systemctl is-enabled wg-quick@wg0
systemctl is-active wg-quick@wg0
ip -4 addr show dev wg0
sudo wg show wg0
```

| 장비 | `wg0`을 관리하는 주체 | 정상 판단 기준 |
|---|---|---|
| 중앙 Ubuntu | Docker의 wg-easy | Docker 자동 시작, 컨테이너 실행, `wg0`과 수신 포트 복구 |
| Linux A·B | `wg-quick@wg0` | `enabled`, `active`, 각자 할당받은 주소 |
| Windows | WireGuard 앱의 해당 터널 | 활성화 뒤 예상 경로와 실제 서비스 접속 확인 |

중앙 서버의 `wg-quick@wg0`이 `disabled / inactive`여도 wg-easy가 `wg0`을 관리하고 있으면 정상입니다. 같은 인터페이스를 두 곳에서 동시에 시작하지 않습니다.

Snap에서는 `snap services docker`의 Startup과 Current를 봅니다. 자동 시작이 꺼져 있다면 기존 서비스의 영향을 확인한 뒤 Snap은 `sudo snap start --enable docker.dockerd`, 일반 설치는 `sudo systemctl enable --now docker.service`로 설정할 수 있습니다. 수동으로 멈춰 둔 wg-easy는 재가동할 때 `sudo docker compose start wg-easy`로 시작합니다.

### 접속 권한 회수와 모니터링

- 새 장치마다 독립된 키를 발급하고 허용할 서비스와 출발지를 기록합니다. 분실한 장치는 즉시 비활성화하고 중앙의 피어 목록, UFW, SSH와 DB 접근 권한까지 정리합니다. 같은 IP를 다시 할당하기 전에 이전 권한이 남아 있지 않은지 확인합니다.
- SSH 키 인증을 다른 터미널에서 검증한 후에만 암호 로그인을 제한합니다. VPN 접속만으로 SSH 사용자를 식별할 수는 없습니다.
- 중앙 서버에서 `sudo docker exec wg-easy wg show wg0 latest-handshakes`와 `sudo docker exec wg-easy wg show wg0 transfer`를 시험 전후로 비교합니다. 로그와 화면을 공유할 때는 계정, 주소, 도메인과 공개키도 가립니다. `wg showconf`와 `wg show all dump`에는 비밀키가 포함될 수 있습니다.

### 설정과 키가 들어 있는 볼륨 백업

`compose.yaml`만 저장하면 피어 키와 계정 정보가 빠집니다. [Docker 볼륨 백업과 복원](https://docs.docker.com/engine/storage/volumes/#back-up-restore-or-migrate-data-volumes)의 원리를 이용해 `/etc/wireguard` 전체를 복사합니다. 아래는 이 글의 **외부 볼륨 방식**에만 해당합니다.

> **백업 중 VPN 연결이 잠시 끊깁니다.** 사무실 LAN이나 콘솔에서 수행합니다. 백업에는 비밀키가 포함됩니다. 암호화한 파일을 서버와 분리된 저장소에 보관하고 암호도 별도로 관리합니다. 이 절차는 wg-easy 설정을 보관하며 PostgreSQL 데이터 백업은 별도입니다. 기존 설치에서는 `wg-lab-data`를 실제 볼륨 이름으로 교체합니다.

먼저 작업 디렉터리, 볼륨, 백업용 이미지를 확인합니다. 이 단계가 실패하면 서비스를 내리지 않습니다.

```bash
cd "$HOME/wg-lab"
sudo docker compose config --quiet
sudo docker volume inspect wg-lab-data
sudo docker pull alpine:3.22
command -v gpg
df -h .
```

다음 블록은 Bash에서 실행합니다. wg-easy만 정지해 자체 설정 DB에 대한 쓰기를 멈춘 뒤 읽기 전용으로 볼륨을 연결합니다. 백업에 실패해도 셸 블록을 빠져나갈 때 컨테이너 시작을 시도합니다.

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

압축 파일을 읽을 수 있다는 것과 실제 복구가 된다는 것은 다른 검증입니다. 별도 시험 장비에서 비어 있는 새 볼륨 이름을 정해 복원합니다. 예시에서 `wg-lab-restore`는 기존에 없는 이름이어야 합니다. 같은 이름의 볼륨을 만들면 [기존 볼륨이 재사용](https://docs.docker.com/reference/cli/docker/volume/create/)됩니다. 시험 서버에서 먼저 `sudo docker volume ls`로 이름이 비어 있는지 확인합니다. 필요한 이미지와 GPG를 준비하고 신뢰할 수 있는 백업 디렉터리에서 실행합니다.

```bash
set -o pipefail
sudo docker volume create wg-lab-restore
gpg --decrypt config.tar.gz.gpg |
  sudo docker run --rm -i --network none \
    --mount type=volume,src=wg-lab-restore,dst=/data \
    alpine:3.22 tar -C /data -xzf -
```

복원에 성공하면 복사한 `compose.yaml`의 `volumes.wg_config.name`을 `wg-lab-restore`로 바꾸고 격리한 환경에서 동일한 이미지 버전으로 기동합니다. 운영망에 같은 키의 서버를 동시에 연결하지 않습니다. 피어 목록과 비활성화한 장치를 대조하고 UFW·sysctl·공유기 설정은 별도 기록에서 복원합니다.

## 11. 구축 결과와 마지막 점검표

처음 구축했을 때 중앙 서버를 재부팅한 뒤 서비스가 돌아오는 것을 확인했습니다. 사무실 LAN과 외부에서 VPN을 끄면 관리 화면에 직접 접속되지 않았고, 집 Windows에서 VPN을 켰을 때는 접속할 수 있었습니다. Linux A와 B 모두 핸드셰이크가 확인됐고 서비스가 `enabled / active`였습니다.

위 결과는 초기 구축 당시의 기록입니다. 이 글에서는 관리 화면과 전달 규칙을 장치별로 좁혔습니다. 아래 점검표로 **자신의 환경에서** 허용한 연결과 차단한 연결을 모두 확인합니다.

- [ ] 공유기의 VPN 관련 포트 전달은 중앙 서버 UDP 51820 한 개입니다.
- [ ] `docker compose ps`에서 wg-easy가 정상 실행되고 중앙 서버에서 세 피어의 핸드셰이크와 송수신 증가를 확인했습니다.
- [ ] 사무실 Linux 두 대는 LAN 주소로, 집 Windows는 외부 주소로 터널을 맺습니다.
- [ ] VPN을 켠 Windows에서 중앙 서버와 Linux A·B에 각각 로그인하고 대상 장비 이름을 확인했습니다.
- [ ] Linux A·B에서 확인한 SSH 출발지 주소가 Windows의 VPN 주소입니다.
- [ ] Linux A와 B 사이의 SSH를 허용한 경우 양방향 로그인을 확인했습니다.
- [ ] 집 Windows의 VPN 주소에서만 관리 화면에 직접 접속할 수 있습니다. 두 Linux 피어, LAN과 외부 공인 주소를 통한 직접 접속은 차단됩니다.
- [ ] 선택한 DB 접속 방식에서 인증이 성공하고 `inet_client_addr()`의 결과가 예상과 같습니다.
- [ ] 사무실에서 VPN 없이 각 서버의 LAN 주소로 SSH를 사용할 수 있습니다.
- [ ] 중앙 서버와 Linux 두 대를 점검 시간에 한 대씩 재부팅한 후, 통신을 발생시켜 터널과 SSH가 복구되는지 확인했습니다.
- [ ] 백업에서 설정을 복원할 수 있고, 폐기한 피어가 다시 활성화되지 않습니다.

중앙 서버에만 접속될 때는 **누가 패킷을 최종 수신하는지**부터 확인하면 됩니다. 관리 화면과 중앙 서버 SSH는 중앙의 `INPUT`을 확인합니다. 다른 Linux로 가는 SSH는 중앙의 `FORWARD`와 목적지의 `INPUT`을 함께 봅니다. 마지막으로 목적지 SSH 로그에 Windows의 VPN 주소가 기록됐다면, 그 주소를 허용하는 서비스 정책까지 확인합니다.
