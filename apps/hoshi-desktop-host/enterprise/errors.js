/** Structured failures for the enterprise gateway sign-in gate. */

/** A gateway failure whose message never carries a token, key or password. */
export class HoshiGatewayError extends Error {
  /**
   * @param message - what failed and what to change, without secret material.
   * @param code - stable machine-routable failure class.
   * @param options - underlying failure, also without secret material.
   */
  constructor(message, code, options) {
    super(message, options)
    this.name = 'HoshiGatewayError'
    this.code = code
  }
}
