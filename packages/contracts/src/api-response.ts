export interface ApiSuccess<T> {
  success: true;
  data: T;
}

export interface ApiErrorDetails {
  [key: string]: unknown;
}

export interface ApiError {
  success: false;
  error: {
    code: string;
    message: string;
    details?: ApiErrorDetails | unknown[];
  };
}

export type ApiResponse<T> = ApiSuccess<T> | ApiError;

export interface HealthData {
  status: "healthy";
  service: "nexus-gateway";
  uptime: number;
  timestamp: string;
  verbose?: boolean;
}

export type HealthResponse = ApiSuccess<HealthData>;
