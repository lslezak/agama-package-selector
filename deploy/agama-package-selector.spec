#
# spec file for the agama-package-selector DUD / installable RPM (SPECIFICATION.md §7.2)
#
# It only repackages the staging tree that `npm run release` assembled: no npm and no network
# inside rpmbuild. Built by scripts/release.mjs with
#   rpmbuild -bb --define "_aps_version <x.y.z>" --define "_aps_staging <dir>" \
#     --define "_aps_url <project page>" …
#
# Agama's DUD mechanism unpacks the payload with rpm2cpio and copies it into the live root;
# scriptlets do not run. That is why the units' multi-user.target.wants/ symlinks are shipped as
# files, and why the RPM has no %post. The boot-options unit adds inst.solver_testcase=1 (§6.4) and
# puts the gateway in front of Agama's web server before Agama starts (§6a.2). The gateway's own unit
# gets no symlink: only that script starts it.
#

Name:           agama-package-selector
Version:        %{_aps_version}
Release:        1
Summary:        Select individual packages for installation in the Agama installer
License:        GPL-2.0-only
URL:            %{_aps_url}
BuildArch:      noarch
# DUD ignores dependencies; the daemon checks the Node version itself (§6.1).
Requires:       nodejs >= 24
AutoReqProv:    no
# The payload is used as is: no stripping, no bytecode checks, no symlink rewriting.
%define __os_install_post %{nil}

%description
A web page for the Agama installer that lists every package of the configured
repositories, with search and filters, and adds the chosen packages to the
software selection. A small daemon indexes the repositories, and a gateway in
front of Agama's web server adds the data to Agama's REST API.

%prep

%build

%install
cp -a %{_aps_staging}/. %{buildroot}/
install -D -m 0644 %{buildroot}/usr/lib/agama-package-selector/agama-package-selector.service \
  %{buildroot}/usr/lib/systemd/system/agama-package-selector.service
mkdir -p %{buildroot}/usr/lib/systemd/system/multi-user.target.wants
ln -s ../agama-package-selector.service \
  %{buildroot}/usr/lib/systemd/system/multi-user.target.wants/agama-package-selector.service
install -D -m 0644 %{buildroot}/usr/lib/agama-package-selector/agama-package-selector-boot-options.service \
  %{buildroot}/usr/lib/systemd/system/agama-package-selector-boot-options.service
ln -s ../agama-package-selector-boot-options.service \
  %{buildroot}/usr/lib/systemd/system/multi-user.target.wants/agama-package-selector-boot-options.service
install -D -m 0644 %{buildroot}/usr/lib/agama-package-selector/agama-package-selector-gateway.service \
  %{buildroot}/usr/lib/systemd/system/agama-package-selector-gateway.service

%files
/usr/share/agama/web_ui/packages
/usr/lib/agama-package-selector
/usr/lib/systemd/system/agama-package-selector.service
/usr/lib/systemd/system/multi-user.target.wants/agama-package-selector.service
/usr/lib/systemd/system/agama-package-selector-gateway.service
/usr/lib/systemd/system/agama-package-selector-boot-options.service
/usr/lib/systemd/system/multi-user.target.wants/agama-package-selector-boot-options.service

%changelog
