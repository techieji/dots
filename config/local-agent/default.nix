{ config, lib, pkgs, ... }:
let
  model = pkgs.fetchurl {
    url = "https://huggingface.co/Qwen/Qwen3-8B-GGUF/resolve/main/Qwen3-8B-Q4_K_M.gguf";
    hash = "sha256-2YzcvQPhfOR2gUNbUVDjTBQX9QtcABndVg5IgsV0V4U=";
  };

  python = pkgs.python3.withPackages (ps: [ ps.flask ]);

  entrypoint = pkgs.writeShellApplication {
    name = "local-agent-entrypoint";
    runtimeInputs = [ pkgs.bash pkgs.coreutils pkgs.curl pkgs.llama-cpp-vulkan pkgs.nodejs pkgs.util-linux ];
    text = builtins.readFile ./entrypoint.sh;
  };

  session = pkgs.writeShellScriptBin "local-pi-session" ''
    exec ${python}/bin/python -I ${./session.py} "$@"
  '';

  modelConfig = pkgs.writeTextDir "etc/local-pi/models.json" (builtins.readFile ./models.json);

  imageRoot = pkgs.buildEnv {
    name = "local-agent-image-root";
    paths = [
      session entrypoint pkgs.pi-coding-agent pkgs.bashInteractive pkgs.coreutils pkgs.curl pkgs.diffutils
      pkgs.findutils pkgs.gitMinimal pkgs.gnugrep pkgs.gnused pkgs.gnutar
      pkgs.llama-cpp-vulkan pkgs.mesa pkgs.nodejs python pkgs.ripgrep pkgs.tini pkgs.util-linux
    ];
    pathsToLink = [ "/bin" "/opt" ];
  };

  image = pkgs.dockerTools.buildLayeredImage {
    name = "local-agent";
    tag = "1.0.0";
    contents = [ imageRoot modelConfig pkgs.cacert ];
    extraCommands = ''mkdir -p work/projects pi-state tmp run'';
    config = {
      Entrypoint = [ "${pkgs.tini}/bin/tini" "--" "${entrypoint}/bin/local-agent-entrypoint" ];
      Env = [
        "HOME=/tmp/home"
        "PATH=/bin"
        "SSL_CERT_FILE=${pkgs.cacert}/etc/ssl/certs/ca-bundle.crt"
        "PI_OFFLINE=1"
        "LOCAL_AGENT_MODEL=/models/Qwen3-8B-Q4_K_M.gguf"
        "VK_DRIVER_FILES=${pkgs.mesa}/share/vulkan/icd.d/radeon_icd.x86_64.json"
      ];
      User = "65532:977";
      WorkingDir = "/work";
    };
  };

  control = pkgs.stdenvNoCC.mkDerivation {
    pname = "local-agent-control";
    version = "1.0.0";
    src = lib.cleanSource ./control;
    nativeBuildInputs = [ pkgs.python3 ];
    buildPhase = ''
      cp ${./session.py} session.py
      python -m py_compile *.py
      python -m unittest discover -v -p '*_test.py'
    '';
    installPhase = ''
      mkdir -p $out/lib/local-agent-control
      cp index.py validation.py lifecycle.py exec.py $out/lib/local-agent-control/
    '';
  };

  controlRunner = pkgs.writeShellApplication {
    name = "local-agent-control";
    runtimeInputs = [ pkgs.coreutils pkgs.python3 pkgs.util-linux pkgs.podman ];
    text = ''exec python ${control}/lib/local-agent-control/index.py'';
  };

  execHelper = pkgs.writeShellScriptBin "local-pi-exec" ''
    exec ${pkgs.coreutils}/bin/env -i \
      PATH=${lib.makeBinPath [ pkgs.podman pkgs.util-linux pkgs.coreutils ]} \
      TERM="''${TERM:-xterm-256color}" COLORTERM="''${COLORTERM:-}" \
      HOME=/root LANG=C.UTF-8 \
      ${pkgs.python3}/bin/python -I ${control}/lib/local-agent-control/exec.py "$@"
  '';

  launcher = pkgs.writeShellApplication {
    name = "local-pi";
    text = builtins.readFile ../../scripts/local-pi;
  };

  powerController = pkgs.writeShellApplication {
    name = "local-agent-power";
    runtimeInputs = [ pkgs.coreutils pkgs.gawk pkgs.systemd ];
    text = builtins.readFile ../../scripts/local-agent-power;
  };

  sleepHook = pkgs.writeShellScript "local-agent-system-sleep" ''
    case "$1" in
      pre)
        touch /run/local-agent-sleeping
        ${pkgs.systemd}/bin/systemctl stop podman-local-agent.service || true
        ;;
      post)
        rm -f /run/local-agent-sleeping
        ;;
    esac
  '';
in {
  users.groups.local-agent-api.gid = 977;
  users.users.prajasekar.extraGroups = [ "local-agent-api" ];

  system.build.local-agent-tests = control;
  environment.systemPackages = [ launcher execHelper ];
  security.sudo.extraRules = [{
    users = [ "prajasekar" ];
    commands = [{ command = "/run/current-system/sw/bin/local-pi-exec"; options = [ "NOPASSWD" ]; }];
  }];

  systemd.tmpfiles.rules = [
    "d /persist/local-agent 0750 root local-agent-api -"
    "d /persist/local-agent/control 0750 root local-agent-api -"
    "d /persist/local-agent/projects 0755 root root -"
    "d /persist/local-agent/pi-state 0700 65532 977 -"
    "d /persist/local-agent/containers 0700 root root -"
    "d /run/local-agent-control 0750 root local-agent-api -"
  ];

  virtualisation.oci-containers = {
    backend = "podman";
    containers.local-agent = {
      image = "local-agent:1.0.0";
      imageFile = image;
      autoStart = false;
      volumes = [
        "/persist/local-agent/pi-state:/pi-state:rw"
        "/persist/local-agent/projects:/work/projects:rw,rslave"
        "${model}:/models/Qwen3-8B-Q4_K_M.gguf:ro"
      ];
      devices = [ "/dev/dri/renderD128:/dev/dri/renderD128" ];
      networks = [ "none" ];
      capabilities = { ALL = false; };
      extraOptions = [
        "--read-only"
        "--security-opt=no-new-privileges"
        "--pids-limit=512"
        "--memory=20g"
        "--memory-swap=20g"
        "--cpu-shares=256"
        "--tmpfs=/tmp:rw,noexec,nosuid,nodev,size=2g"
        "--tmpfs=/run:rw,nosuid,nodev,mode=1777,size=16m"
        "--log-opt=max-size=10mb"
      ];
    };
  };

  systemd.services.local-agent-work-mount = {
    description = "Prepare one-way local-agent project mount propagation";
    requiredBy = [ "local-agent-control.service" "podman-local-agent.service" ];
    before = [ "local-agent-control.service" "podman-local-agent.service" ];
    unitConfig.RequiresMountsFor = "/persist/local-agent/projects";
    serviceConfig = { Type = "oneshot"; RemainAfterExit = true; };
    script = ''
      set -eu
      target=/persist/local-agent/projects
      ${pkgs.util-linux}/bin/mountpoint -q "$target" || ${pkgs.util-linux}/bin/mount --bind "$target" "$target"
      ${pkgs.util-linux}/bin/mount --make-rshared "$target"
    '';
  };

  systemd.services.local-agent-control = {
    description = "Authorize and mount narrow local-agent project grants";
    wantedBy = [ "multi-user.target" ];
    requires = [ "local-agent-work-mount.service" ];
    after = [ "local-agent-work-mount.service" ];
    unitConfig.RequiresMountsFor = "/persist/local-agent";
    environment = {
      LOCAL_AGENT_ALLOWED_ROOTS = "/home/prajasekar/Documents/projects";
      LOCAL_AGENT_EXPECTED_UID = "1000";
      LOCAL_AGENT_API_GROUP = "local-agent-api";
    };
    serviceConfig = {
      Type = "simple";
      ExecStart = "${controlRunner}/bin/local-agent-control";
      Restart = "on-failure";
      RestartSec = 2;
      UMask = "0007";
      CapabilityBoundingSet = [ "CAP_CHOWN" "CAP_DAC_OVERRIDE" "CAP_FOWNER" "CAP_SETGID" "CAP_SETUID" "CAP_SYS_ADMIN" ];
      RestrictAddressFamilies = [ "AF_UNIX" "AF_NETLINK" ];
    };
  };

  systemd.services.podman-local-agent = {
    restartTriggers = [ image ];
    requires = [ "local-agent-work-mount.service" ];
    after = [ "local-agent-work-mount.service" "persist.mount" ];
    partOf = [ "local-agent-power.service" ];
    unitConfig = {
      RequiresMountsFor = "/persist/local-agent";
      StartLimitIntervalSec = 300;
      StartLimitBurst = 3;
    };
    serviceConfig = {
      Restart = lib.mkForce "on-failure";
      RestartSec = 10;
      TimeoutStopSec = lib.mkForce 5;
      CPUWeight = 25;
      IOWeight = 25;
    };
    preStop = lib.mkForce ''
      podman stop --ignore --time 2 --cidfile=/run/local-agent/ctr-id || true
    '';
  };

  systemd.services.local-agent-power = {
    description = "Run the local agent only while external power is available";
    wantedBy = [ "multi-user.target" ];
    after = [ "local-fs.target" "podman.service" ];
    unitConfig.RequiresMountsFor = "/persist/local-agent";
    serviceConfig = {
      Type = "notify";
      NotifyAccess = "all";
      ExecStart = "${powerController}/bin/local-agent-power";
      Restart = "on-failure";
      RestartSec = 5;
      TimeoutStopSec = 10;
      WatchdogSec = 20;
    };
  };

  environment.etc."systemd/system-sleep/local-agent".source = sleepHook;
}
