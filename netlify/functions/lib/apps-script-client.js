/**
 * ============================================================================
 * DONATION MONITORING & TRANSPARENCY SYSTEM
 * Pengelola Beasiswa Ikatan Alumni UPI (IKA UPI)
 * 
 * apps-script-client.js - Server-to-Server Apps Script Gateway Client (Milestone 3.2)
 * 
 * Secure internal client communicating with Google Apps Script Web App.
 * Passes gateway_secret exclusively inside POST JSON body, eliminating credential
 * exposure in URL query strings and proxy server access logs.
 * ============================================================================
 */

class AppsScriptClient {
  constructor(config = {}) {
    this.appsScriptUrl = config.appsScriptUrl || process.env.APPS_SCRIPT_URL || '';
    this.webhookSecretKey = config.webhookSecretKey || process.env.WEBHOOK_SECRET_KEY || '';
    this.fetchFn = config.fetchFn || (typeof fetch !== 'undefined' ? fetch : null);
  }

  /**
   * Internal POST dispatcher with body-embedded gateway_secret
   */
  async _postAction(action, data = {}) {
    if (!this.appsScriptUrl || !this.webhookSecretKey) {
      return {
        success: false,
        statusCode: 503,
        error: 'CONFIG_MISSING',
        message: 'APPS_SCRIPT_URL atau WEBHOOK_SECRET_KEY belum dikonfigurasi di gateway server.'
      };
    }

    if (!this.fetchFn) {
      return {
        success: false,
        statusCode: 500,
        error: 'FETCH_UNAVAILABLE',
        message: 'Fetch API tidak tersedia di runtime.'
      };
    }

    const requestPayload = {
      action: action,
      gateway_secret: this.webhookSecretKey,
      ...data
    };

    try {
      const response = await this.fetchFn(this.appsScriptUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(requestPayload)
      });

      const responseText = await response.text();
      let responseJson;
      try {
        responseJson = JSON.parse(responseText);
      } catch (parseErr) {
        return {
          success: false,
          statusCode: 502,
          error: 'BAD_GATEWAY',
          message: 'Respons dari Google Apps Script bukan JSON yang valid.'
        };
      }

      return responseJson;
    } catch (networkErr) {
      return {
        success: false,
        statusCode: 502,
        error: 'APPS_SCRIPT_UNREACHABLE',
        message: 'Gagal menghubungi backend Google Apps Script: ' + networkErr.message
      };
    }
  }

  /**
   * Lookup user by Google Sub ID
   */
  async getUserByGoogleSub(googleSub) {
    return this._postAction('auth_get_user_by_sub', { google_sub: googleSub });
  }

  /**
   * Lookup user by internal User ID
   */
  async getUserById(userId) {
    return this._postAction('auth_get_user_by_id', { user_id: userId });
  }

  /**
   * Lookup user by email
   */
  async getUserByEmail(email) {
    return this._postAction('auth_get_user_by_email', { email: email });
  }

  /**
   * Provision a new user with default DONOR role
   */
  async createUser(userData) {
    return this._postAction('auth_create_user', { userData: userData });
  }

  /**
   * Update last login timestamp
   */
  async updateUserLastLogin(userId) {
    return this._postAction('auth_update_last_login', { user_id: userId });
  }

  /**
   * Fetch current account status and token_version for session revocation checks
   */
  async getUserStatus(userId) {
    return this._postAction('auth_get_status', { user_id: userId });
  }

  /**
   * Fetch active roles
   */
  async getActiveUserRoles(userId) {
    return this._postAction('auth_get_roles', { user_id: userId });
  }

  /**
   * Revoke active user session(s) by incrementing token_version on server
   * Milestone 3.3A Update
   */
  async revokeUserSession(userId, reason = 'USER_LOGOUT') {
    return this._postAction('auth_revoke_session', { user_id: userId, reason: reason });
  }
}

module.exports = {
  AppsScriptClient
};
