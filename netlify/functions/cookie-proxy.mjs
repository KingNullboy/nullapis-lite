(() => {
	'use strict';

	if (window.CookieCloud) {
		console.warn('[Cookie Cloud] Already loaded.');
		return;
	}

	const CookieCloud = {
		// Configuration (matches export const config = { path: "/cookie" })
		proxyUrl: 'https://nullapis-lite.netlify.app/cookie',
		username: localStorage.getItem('CookieCloudUsername') || null,

		revision: null,
		exists: false,

		ready: false,
		startupChecked: false,
		loadingCloud: false,

		uploading: false,
		pendingSave: null,
		uploadTimer: null,

		initialized: false,
		hooksInstalled: false,
		menuInstalled: false,

		ui: {
			status: 'Not logged in.',
			conflict: null
		},

		// API communication via proxy (HttpOnly session cookie)
		async request(endpoint, options = {}) {
			console.log('[Cookie Cloud] API request:', endpoint);

			const url = new URL(this.proxyUrl);
			url.searchParams.set('path', '/api' + endpoint);

			let response;

			try {
				response = await fetch(url, {
					...options,
					credentials: 'include',
					headers: {
						...(options.body ? {
							'Content-Type': 'application/json'
						} : {}),
						...options.headers
					}
				});
			} catch (error) {
				throw new Error(
					'Network/CORS block (' + window.location.origin + ' -> proxy): ' + error.message
				);
			}

			const data = await response.json().catch(() => ({}));

			if (response.status === 401) {
				this.username = null;
				this.ready = false;

				localStorage.removeItem('CookieCloudUsername');

				this.setStatus('Session expired. Please log in.');

				const error = new Error(
					'Authentication required. Please log in.'
				);

				error.status = 401;
				throw error;
			}

			if (response.status === 403) {
				const error = new Error(
					data.msg || 'Account banned or access denied.'
				);

				error.status = 403;
				throw error;
			}

			if (!response.ok) {
				const error = new Error(
					data.msg || data.error || 'API request failed (' + response.status + ').'
				);

				error.status = response.status;
				error.data = data;

				throw error;
			}

			return data;
		},

		// Notifications
		notify(title, message, icon = [2, 3]) {
			if (typeof Game.Notify === 'function') {
				Game.Notify(title, message, icon);
			}

			console.log('[Cookie Cloud] ' + title + ': ' + message);
		},

		// Status handling
		setStatus(status) {
			this.ui.status = status;

			const element = document.getElementById(
				'cookieCloudStatus'
			);

			if (element) {
				element.textContent = status;
			}
		},

		connectedStatus() {
			return `Connected (${this.username}) • Revision ${this.revision}`;
		},

		// Startup / Fallback Login Modal
		promptLogin() {
			return new Promise((resolve) => {
				const existing = document.getElementById('cookieCloudLoginModal');
				if (existing) existing.remove();

				const overlay = document.createElement('div');
				overlay.id = 'cookieCloudLoginModal';
				overlay.style.cssText = `
					position: fixed;
					inset: 0;
					z-index: 1000000;
					background: rgba(0, 0, 0, 0.8);
					display: flex;
					align-items: center;
					justify-content: center;
					font-family: Arial, sans-serif;
				`;

				overlay.innerHTML = `
					<div style="
						background: #1b1b1b;
						color: #fff;
						padding: 24px;
						border: 2px solid #666;
						border-radius: 8px;
						width: 340px;
						max-width: 90%;
						box-shadow: 0 8px 32px rgba(0,0,0,0.85);
					">
						<h2 style="margin: 0 0 8px 0;">Cookie Cloud Login</h2>
						<p style="margin: 0 0 16px 0; font-size: 13px; color: #bbb;">
							Sign in with your NullWeb account to sync your save.
						</p>
						<label style="display:block; font-size:12px; margin-bottom:4px;">Username</label>
						<input id="ccLoginUser" type="text" autocomplete="username" style="
							width: 100%;
							box-sizing: border-box;
							padding: 8px;
							margin-bottom: 12px;
							background: #111;
							color: #fff;
							border: 1px solid #555;
							border-radius: 4px;
						">
						<label style="display:block; font-size:12px; margin-bottom:4px;">Password</label>
						<input id="ccLoginPass" type="password" autocomplete="current-password" style="
							width: 100%;
							box-sizing: border-box;
							padding: 8px;
							margin-bottom: 12px;
							background: #111;
							color: #fff;
							border: 1px solid #555;
							border-radius: 4px;
						">
						<p id="ccLoginError" style="
							margin: 0 0 12px 0;
							font-size: 12px;
							color: #ff5555;
							min-height: 16px;
						"></p>
						<div style="display:flex; gap:8px;">
							<button id="ccLoginSubmit" style="
								flex: 1;
								padding: 10px;
								cursor: pointer;
								background: #2f6fed;
								color: #fff;
								border: none;
								border-radius: 4px;
								font-weight: bold;
							">Login</button>
							<button id="ccLoginCancel" style="
								padding: 10px 14px;
								cursor: pointer;
								background: #333;
								color: #ccc;
								border: 1px solid #555;
								border-radius: 4px;
							">Skip</button>
						</div>
					</div>
				`;

				document.body.appendChild(overlay);

				const userInput = document.getElementById('ccLoginUser');
				const passInput = document.getElementById('ccLoginPass');
				const errorBox = document.getElementById('ccLoginError');
				const submitBtn = document.getElementById('ccLoginSubmit');
				const cancelBtn = document.getElementById('ccLoginCancel');

				userInput.focus();

				const handleSubmit = async () => {
					const username = userInput.value.trim();
					const password = passInput.value;

					if (!username || !password) {
						errorBox.textContent = 'Username and password are required.';
						return;
					}

					submitBtn.disabled = true;
					submitBtn.textContent = 'Logging in...';
					errorBox.textContent = '';

					try {
						await this.authenticate(username, password);
						overlay.remove();
						if (Game.onMenu === 'prefs') {
							Game.UpdateMenu();
						}
						resolve(true);
					} catch (err) {
						errorBox.textContent = err.message;
						submitBtn.disabled = false;
						submitBtn.textContent = 'Login';
					}
				};

				submitBtn.addEventListener('click', handleSubmit);
				passInput.addEventListener('keypress', (e) => {
					if (e.key === 'Enter') handleSubmit();
				});
				cancelBtn.addEventListener('click', () => {
					overlay.remove();
					this.setStatus('Not logged in.');
					if (Game.onMenu === 'prefs') {
						Game.UpdateMenu();
					}
					resolve(false);
				});
			});
		},

		// Authenticate credentials without triggering startupSync immediately
		async authenticate(username, password) {
			username = username.trim();

			if (!username || !password) {
				throw new Error(
					'Username and password are required.'
				);
			}

			this.ready = false;

			clearTimeout(this.uploadTimer);
			this.uploadTimer = null;
			this.pendingSave = null;

			this.revision = null;
			this.exists = false;
			this.startupChecked = false;

			const data = await this.request('/auth/login', {
				method: 'POST',
				body: JSON.stringify({
					username,
					password
				})
			});

			this.username = data.username || username;

			localStorage.setItem(
				'CookieCloudUsername',
				this.username
			);

			this.setStatus('Logged in as ' + this.username);

			this.notify(
				'Cookie Cloud',
				'Logged in as ' + this.username + '!'
			);
		},

		// Login from Options menu (authenticates + runs startupSync)
		async login(username, password) {
			await this.authenticate(username, password);
			await this.startupSync();
		},

		// Logout
		async logout() {
			this.ready = false;

			clearTimeout(this.uploadTimer);
			this.uploadTimer = null;
			this.pendingSave = null;

			try {
				await this.request('/auth/logout', {
					method: 'POST'
				});
			} catch {
				console.warn('[Cookie Cloud] Logout request failed.');
			}

			this.username = null;
			this.revision = null;
			this.exists = false;
			this.startupChecked = false;

			this.ui.conflict = null;

			localStorage.removeItem('CookieCloudUsername');

			document.getElementById(
				'cookieCloudConflict'
			)?.remove();

			this.setStatus('Logged out.');

			this.notify(
				'Cookie Cloud',
				'Logged out successfully.'
			);

			if (Game.onMenu === 'prefs') {
				Game.UpdateMenu();
			}
		},

		// Verify session (matches /api/cookiecloud/me)
		async verifySession() {
			const me = await this.request('/cookiecloud/me');

			this.username = me.username;

			localStorage.setItem(
				'CookieCloudUsername',
				this.username
			);

			return me;
		},

		// Cloud status (matches /api/cookiecloud/status)
		async refreshStatus() {
			const status = await this.request(
				'/cookiecloud/status'
			);

			this.exists = status.exists;
			this.revision = status.revision;

			return status;
		},

		// Local save
		getLocalSave() {
			const save = Game.WriteSave(1);

			if (typeof save !== 'string' || !save.length) {
				throw new Error(
					'Cookie Clicker produced an invalid save.'
				);
			}

			return save;
		},

		// Upload save (matches /api/cookiecloud/save)
		async uploadSnapshot(saveData, expectedRevision) {
			return await this.request('/cookiecloud/save', {
				method: 'PUT',
				body: JSON.stringify({
					saveData,
					expectedRevision
				})
			});
		},

		// Download save (matches /api/cookiecloud/save)
		async downloadCloudSave() {
			const cloud = await this.request(
				'/cookiecloud/save'
			);

			return {
				saveData: cloud.saveData ?? cloud.save_data,
				revision: cloud.revision,
				hash: cloud.hash,
				updatedAt: cloud.updatedAt
			};
		},

		// Apply cloud save
		async loadCloudSave(saveData, revision) {
			if (
				typeof saveData !== 'string' ||
				!saveData.length
			) {
				throw new Error(
					'Cloud returned an invalid save.'
				);
			}

			this.loadingCloud = true;

			try {
				Game.LoadSave(saveData);
			} finally {
				this.loadingCloud = false;
			}

			this.revision = revision;
			this.exists = true;
		},

		// Initial synchronization
		async startupSync() {
			console.log('[Cookie Cloud] startupSync called');

			if (this.startupChecked) return;

			this.startupChecked = true;
			this.ready = false;

			this.setStatus('Synchronizing...');

			try {
				await this.verifySession();

				const status = await this.refreshStatus();

				console.log(
					'[Cookie Cloud] Cloud status:',
					status
				);

				if (status.exists) {
					console.log(
						'[Cookie Cloud] Cloud save found.'
					);

					const cloud = await this.downloadCloudSave();

					await this.loadCloudSave(
						cloud.saveData,
						cloud.revision
					);

					this.notify(
						'Cookie Cloud',
						'Cloud save loaded successfully!'
					);
				} else {
					console.log(
						'[Cookie Cloud] No cloud save found.'
					);

					const localSave = this.getLocalSave();

					const result = await this.uploadSnapshot(
						localSave,
						0
					);

					this.revision = result.revision ?? 1;
					this.exists = true;

					this.notify(
						'Cookie Cloud',
						'Cloud save created successfully!'
					);
				}

				this.ready = true;

				this.setStatus(this.connectedStatus());

				console.log(
					'[Cookie Cloud] Synchronization complete. Revision:',
					this.revision
				);
			} catch (error) {
				console.error(
					'[Cookie Cloud] Startup synchronization failed:',
					error
				);

				this.ready = false;

				if (error.status === 401) {
					this.startupChecked = false;
					const loggedIn = await this.promptLogin();
					if (loggedIn) {
						return this.startupSync();
					}
					return;
				}

				this.setStatus(error.message);

				this.notify(
					'Cookie Cloud',
					'Synchronization failed: ' + error.message,
					[3, 5]
				);
			}

			if (Game.onMenu === 'prefs') {
				Game.UpdateMenu();
			}
		},

		// Schedule upload
		scheduleUpload() {
			if (!this.ready || this.loadingCloud) return;

			try {
				this.pendingSave = this.getLocalSave();
			} catch (error) {
				console.error(
					'[Cookie Cloud] Could not prepare save:',
					error
				);

				return;
			}

			clearTimeout(this.uploadTimer);

			this.uploadTimer = setTimeout(() => {
				this.uploadTimer = null;
				this.processQueue();
			}, 2000);
		},

		// Manual synchronization
		syncNow() {
			if (!this.username) {
				this.setStatus('Please log in first.');
				return;
			}

			if (!this.ready) {
				this.startupChecked = false;
				this.startupSync();
				return;
			}

			this.scheduleUpload();
			this.setStatus('Sync queued...');
		},

		// Upload queue
		async processQueue() {
			if (
				this.uploading ||
				!this.ready ||
				this.ui.conflict
			) {
				return;
			}

			this.uploading = true;

			try {
				while (
					this.pendingSave !== null &&
					this.ready &&
					!this.ui.conflict
				) {
					const saveData = this.pendingSave;
					this.pendingSave = null;

					if (this.revision === null) {
						await this.refreshStatus();
					}

					const expected = this.revision;

					try {
						const result = await this.uploadSnapshot(
							saveData,
							expected
						);

						this.revision =
							result.revision ?? (expected + 1);

						this.exists = true;

						this.setStatus(this.connectedStatus());

						console.log(
							'[Cookie Cloud] Uploaded revision',
							this.revision
						);
					} catch (error) {
						if (error.status === 409) {
							await this.resolveConflict(saveData);
						} else {
							throw error;
						}
					}
				}
			} catch (error) {
				console.error(
					'[Cookie Cloud] Upload failed:',
					error
				);

				this.setStatus(
					'Upload failed: ' + error.message
				);

				this.notify(
					'Cookie Cloud',
					'Upload failed: ' + error.message,
					[3, 5]
				);
			} finally {
				this.uploading = false;

				if (
					this.pendingSave !== null &&
					this.ready &&
					!this.ui.conflict
				) {
					this.processQueue();
				}
			}
		},

		// Revision conflicts
		async resolveConflict(localSave) {
			console.warn(
				'[Cookie Cloud] Revision conflict detected.'
			);

			const cloud = await this.downloadCloudSave();

			this.ui.conflict = {
				localSave,
				cloudSave: cloud.saveData,
				cloudRevision: cloud.revision
			};

			this.setStatus(
				'Save conflict requires attention.'
			);

			this.showConflictDialog();
		},

		// Finish conflict resolution
		finishConflict() {
			this.ui.conflict = null;

			if (
				this.pendingSave !== null &&
				this.ready
			) {
				this.processQueue();
			} else {
				this.setStatus(this.connectedStatus());
			}
		},

		// Conflict dialog
		showConflictDialog() {
			const conflict = this.ui.conflict;

			if (!conflict) return;

			document.getElementById(
				'cookieCloudConflict'
			)?.remove();

			const dialog = document.createElement('div');

			dialog.id = 'cookieCloudConflict';

			dialog.style.cssText = `
				position:fixed;
				inset:0;
				z-index:1000000;
				background:rgba(0,0,0,.8);
				display:flex;
				align-items:center;
				justify-content:center;
			`;

			const panel = document.createElement('div');

			panel.style.cssText = `
				background:#222;
				color:white;
				padding:24px;
				border:2px solid #777;
				border-radius:8px;
				width:360px;
				max-width:90%;
				font-family:Arial,sans-serif;
				box-shadow:0 5px 30px #000;
			`;

			const heading = document.createElement('h2');
			heading.textContent = 'Cookie Cloud Conflict';

			const description = document.createElement('p');
			description.textContent =
				'Your cloud save has a different revision from your local save.';

			const revision = document.createElement('p');
			revision.textContent =
				'Cloud revision: ' + conflict.cloudRevision;

			const instructions = document.createElement('p');
			instructions.textContent =
				'Choose which save to keep:';

			const overwrite = document.createElement('button');
			overwrite.textContent = 'Overwrite Cloud';

			const download = document.createElement('button');
			download.textContent = 'Load Cloud';

			for (const button of [overwrite, download]) {
				button.style.cssText = `
					width:100%;
					padding:12px;
					margin:5px 0;
					cursor:pointer;
				`;
			}

			panel.append(
				heading,
				description,
				revision,
				instructions,
				overwrite,
				download
			);

			dialog.appendChild(panel);
			document.body.appendChild(dialog);

			overwrite.onclick = async () => {
				overwrite.disabled = true;
				download.disabled = true;

				try {
					const result = await this.uploadSnapshot(
						conflict.localSave,
						conflict.cloudRevision
					);

					this.revision =
						result.revision ??
						(conflict.cloudRevision + 1);

					this.exists = true;

					dialog.remove();
					this.ui.conflict = null;

					this.setStatus(this.connectedStatus());

					this.notify(
						'Cookie Cloud',
						'Cloud save overwritten successfully!'
					);

					this.finishConflict();
				} catch (error) {
					console.error(
						'[Cookie Cloud] Conflict overwrite failed:',
						error
					);

					overwrite.disabled = false;
					download.disabled = false;

					if (error.status === 409) {
						try {
							await this.resolveConflict(
								conflict.localSave
							);
						} catch (refreshError) {
							this.notify(
								'Cookie Cloud',
								'Could not refresh conflict: ' +
								refreshError.message,
								[3, 5]
							);
						}

						return;
					}

					this.notify(
						'Cookie Cloud',
						'Could not overwrite cloud save: ' +
						error.message,
						[3, 5]
					);
				}
			};

			download.onclick = async () => {
				overwrite.disabled = true;
				download.disabled = true;

				try {
					this.pendingSave = null;

					await this.loadCloudSave(
						conflict.cloudSave,
						conflict.cloudRevision
					);

					dialog.remove();
					this.ui.conflict = null;

					this.setStatus(this.connectedStatus());

					this.notify(
						'Cookie Cloud',
						'Cloud save loaded successfully!'
					);

					this.finishConflict();
				} catch (error) {
					console.error(
						'[Cookie Cloud] Cloud load failed:',
						error
					);

					overwrite.disabled = false;
					download.disabled = false;

					this.notify(
						'Cookie Cloud',
						'Could not load cloud save: ' +
						error.message,
						[3, 5]
					);
				}
			};
		},

		// Install game hooks
		installHooks() {
			if (this.hooksInstalled) return;

			this.hooksInstalled = true;

			const originalWriteSave = Game.WriteSave;

			Game.WriteSave = function (type) {
				const result = originalWriteSave.apply(
					this,
					arguments
				);

				if (typeof type === 'undefined') {
					CookieCloud.scheduleUpload();
				}

				return result;
			};

			const originalLoadSave = Game.LoadSave;

			Game.LoadSave = function (data, ignoreVersionIssues) {
				const result = originalLoadSave.apply(
					this,
					arguments
				);

				if (
					!CookieCloud.loadingCloud &&
					!CookieCloud.startupChecked
				) {
					setTimeout(() => {
						CookieCloud.startupSync();
					}, 0);
				}

				return result;
			};
		},

		// Preferences menu
		installMenu() {
			if (this.menuInstalled) return;

			this.menuInstalled = true;

			const originalUpdateMenu = Game.UpdateMenu;

			Game.UpdateMenu = function () {
				originalUpdateMenu.apply(this, arguments);

				if (Game.onMenu !== 'prefs') return;

				const anchor = document.getElementById('menu');

				if (!anchor) return;

				document.getElementById(
					'cookieCloudSettings'
				)?.remove();

				const section = document.createElement('div');

				section.className = 'subsection';
				section.id = 'cookieCloudSettings';

				const title = document.createElement('div');
				title.className = 'title';
				title.textContent = 'Cookie Cloud';

				section.appendChild(title);

				if (CookieCloud.username) {
					const note = document.createElement('div');
					note.className = 'note';

					note.textContent =
						'Signed in to NullWeb Cookie Cloud as ' +
						CookieCloud.username + '.';

					const noteListing = document.createElement('div');
					noteListing.className = 'listing';
					noteListing.appendChild(note);

					section.appendChild(noteListing);

					const actions = document.createElement('div');
					actions.className = 'listing';

					const sync = document.createElement('button');
					sync.className = 'smallFancyButton';
					sync.textContent = 'Sync Now';

					const logout = document.createElement('button');
					logout.className = 'smallFancyButton';
					logout.textContent = 'Logout';

					actions.append(sync, logout);
					section.appendChild(actions);

					sync.onclick = () => {
						CookieCloud.syncNow();
					};

					logout.onclick = async () => {
						logout.disabled = true;
						await CookieCloud.logout();
					};
				} else {
					const note = document.createElement('div');
					note.className = 'note';

					note.textContent =
						'Log in with your NullWeb account to sync your Cookie Clicker save.';

					const noteListing = document.createElement('div');
					noteListing.className = 'listing';
					noteListing.appendChild(note);

					section.appendChild(noteListing);

					const usernameLabel = document.createElement('strong');
					usernameLabel.textContent = 'Username';

					const usernameInput = document.createElement('input');
					usernameInput.id = 'cookieCloudUsername';
					usernameInput.type = 'text';
					usernameInput.placeholder = 'Username';
					usernameInput.autocomplete = 'username';
					usernameInput.style.width = '80%';

					const usernameListing = document.createElement('div');
					usernameListing.className = 'listing';

					usernameListing.append(
						usernameLabel,
						document.createElement('br'),
						usernameInput
					);

					section.appendChild(usernameListing);

					const passwordLabel = document.createElement('strong');
					passwordLabel.textContent = 'Password';

					const passwordInput = document.createElement('input');
					passwordInput.id = 'cookieCloudPassword';
					passwordInput.type = 'password';
					passwordInput.placeholder = 'Password';
					passwordInput.autocomplete = 'current-password';
					passwordInput.style.width = '80%';

					const passwordListing = document.createElement('div');
					passwordListing.className = 'listing';

					passwordListing.append(
						passwordLabel,
						document.createElement('br'),
						passwordInput
					);

					section.appendChild(passwordListing);

					const loginListing = document.createElement('div');
					loginListing.className = 'listing';

					const loginButton = document.createElement('button');
					loginButton.className = 'smallFancyButton';
					loginButton.textContent = 'Login';

					loginListing.appendChild(loginButton);
					section.appendChild(loginListing);

					const doLogin = async () => {
						loginButton.disabled = true;

						CookieCloud.setStatus('Logging in...');

						try {
							await CookieCloud.login(
								usernameInput.value,
								passwordInput.value
							);

							Game.UpdateMenu();
						} catch (error) {
							console.error(
								'[Cookie Cloud] Login failed:',
								error
							);

							CookieCloud.setStatus(
								'Login failed: ' + error.message
							);

							loginButton.disabled = false;
						}
					};

					loginButton.onclick = doLogin;

					passwordInput.addEventListener('keypress', event => {
						if (event.key === 'Enter') {
							doLogin();
						}
					});
				}

				const statusListing = document.createElement('div');
				statusListing.className = 'listing';

				const statusLabel = document.createElement('strong');
				statusLabel.textContent = 'Status: ';

				const status = document.createElement('span');
				status.id = 'cookieCloudStatus';
				status.textContent = CookieCloud.ui.status;

				statusListing.append(statusLabel, status);
				section.appendChild(statusListing);

				anchor.appendChild(section);
			};
		},

		// Initialization
		async init() {
			if (this.initialized) return;

			this.initialized = true;

			console.log('[Cookie Cloud] Initializing.');

			this.installHooks();
			this.installMenu();

			this.setStatus(
				this.username
					? 'Checking session for ' + this.username + '...'
					: 'Checking session...'
			);

			let loggedIn = false;

			try {
				await this.verifySession();
				loggedIn = true;
			} catch (error) {
				console.warn(
					'[Cookie Cloud] Existing session unavailable:',
					error
				);

				this.username = null;
				localStorage.removeItem('CookieCloudUsername');
				this.setStatus('Waiting for login...');

				loggedIn = await this.promptLogin();
			}

			if (loggedIn && Game.ready && !this.startupChecked) {
				this.startupSync();
			}

			if (Game.onMenu === 'prefs') {
				Game.UpdateMenu();
			}

			console.log('[Cookie Cloud] Initialized.');
		}
	};

	window.CookieCloud = CookieCloud;

	// NullWeb mod loader entry point
	function waitForGame() {
		if (
			typeof Game !== 'undefined' &&
			Game.WriteSave &&
			Game.LoadSave &&
			Game.Notify &&
			Game.UpdateMenu
		) {
			CookieCloud.init();
			return;
		}

		setTimeout(waitForGame, 250);
	}

	waitForGame();
})();
