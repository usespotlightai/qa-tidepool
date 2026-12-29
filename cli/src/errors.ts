export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UsageError';
  }
}

/** A request exceeded --timeout; carried as the abort reason of the request's signal. */
export class TimeoutError extends ApiError {
  constructor(message: string) {
    super(0, message);
    this.name = 'TimeoutError';
  }
}

/** The overall --deadline passed; carried as the abort reason of the shared signal. */
export class DeadlineError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DeadlineError';
  }
}
