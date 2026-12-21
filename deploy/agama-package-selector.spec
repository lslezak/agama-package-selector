#
# spec file for the agama-package-selector DUD / installable RPM (SPECIFICATION.md §7.2)
#
# It only repackages the staging tree that `npm run release` assembled: no npm and no network
# inside rpmbuild. Built by scripts/release.mjs with
#   rpmbuild -bb --define "_aps_version <x.y.z>" --define "_aps_staging <dir>" …
#
# Agama's DUD mechanism unpacks the payload with rpm2cpio and copies it into the live root;
# scriptlets do not run. That is why the unit's multi-user.target.wants/ symlink is shipped as
# a file, and why the RPM has no %post.
#

Name:           agama-package-selector
Version:        %{_aps_version}
Release:        1
Summary:        Select individual packages for installation in the Agama installer
License:        GPL-2.0-only
URL:            https://github.com/lslezak/agama-package-selector
BuildArch:      noarch
# DUD ignores dependencies; the daemon checks the Node version itself (§6.1).
Requires:       nodejs >= 24
AutoReqProv:    no
# The payload is used as is: no stripping, no bytecode checks, no symlink rewriting.
%define __os_install_post %{nil}

%description
A web page for the Agama installer that lists every package of the configured
repositories, with search and filters, and adds the chosen packages to the
software selection. A small daemon indexes the repositories into static files
under /run (tmpfs), which Agama's web server serves at /packages/.

%prep

%build

%install
cp -a %{_aps_staging}/. %{buildroot}/
install -D -m 0644 %{buildroot}/usr/lib/agama-package-selector/agama-package-selector.service \
  %{buildroot}/usr/lib/systemd/system/agama-package-selector.service
mkdir -p %{buildroot}/usr/lib/systemd/system/multi-user.target.wants
ln -s ../agama-package-selector.service \
  %{buildroot}/usr/lib/systemd/system/multi-user.target.wants/agama-package-selector.service

%files
/usr/share/agama/web_ui/packages
/usr/lib/agama-package-selector
/usr/lib/systemd/system/agama-package-selector.service
/usr/lib/systemd/system/multi-user.target.wants/agama-package-selector.service

%changelog
