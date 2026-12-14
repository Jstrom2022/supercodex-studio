// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

export enum LogLevel {
  DEBUG = 0,
  INFO = 1,
  WARN = 2,
  ERROR = 3,
  NONE = 4,
}

export type LogLevelString = 'DEBUG' | 'INFO' | 'WARN' | 'ERROR' | 'NONE';

export interface LoggerConfig {
  level: LogLevel;
  componentLevels?: Record<string, LogLevel>;
}

export interface ILogger {
  debug(...args: unknown[]): void;
  info(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
  setLevel(level: LogLevel | LogLevelString): void;
  getLevel(): LogLevel;
  setComponentLevel(component: string, level: LogLevel | LogLevelString): void;
  getComponentLevel(component: string): LogLevel | undefined;
  resetToDefaults(): void;
}

function parseLogLevel(level: LogLevel | LogLevelString): LogLevel {
  if (typeof level === 'number') return level;
  return LogLevel[level];
}

let globalLevel: LogLevel = LogLevel.ERROR;
const globalComponentLevels = new Map<string, LogLevel>();

export class Logger implements ILogger {
  private level: LogLevel;
  private componentLevels: Map<string, LogLevel>;
  private namespace: string;

  constructor(namespace: string = '', config?: Partial<LoggerConfig>) {
    this.namespace = namespace;
    this.level = config?.level ?? globalLevel;
    this.componentLevels = new Map(globalComponentLevels);
    if (config?.componentLevels) {
      for (const [component, lvl] of Object.entries(config.componentLevels)) {
        this.componentLevels.set(component, lvl);
      }
    }
  }

  private getEffectiveLevel(): LogLevel {
    if (this.namespace) {
      const localComp = this.componentLevels.get(this.namespace);
      if (localComp !== undefined) return localComp;
      const sharedComp = globalComponentLevels.get(this.namespace);
      if (sharedComp !== undefined) return sharedComp;
    }
    return this.level;
  }

  private shouldLog(messageLevel: LogLevel): boolean {
    return messageLevel >= this.getEffectiveLevel();
  }

  private formatMessage(...args: unknown[]): unknown[] {
    return this.namespace ? [`[${this.namespace}]`, ...args] : args;
  }

  debug(...args: unknown[]): void {
    if (this.shouldLog(LogLevel.DEBUG)) {
      console.debug(...this.formatMessage(...args));
    }
  }

  info(...args: unknown[]): void {
    if (this.shouldLog(LogLevel.INFO)) {
      console.info(...this.formatMessage(...args));
    }
  }

  warn(...args: unknown[]): void {
    if (this.shouldLog(LogLevel.WARN)) {
      console.warn(...this.formatMessage(...args));
    }
  }

  error(...args: unknown[]): void {
    if (this.shouldLog(LogLevel.ERROR)) {
      console.error(...this.formatMessage(...args));
    }
  }

  setLevel(level: LogLevel | LogLevelString): void {
    this.level = parseLogLevel(level);
  }

  getLevel(): LogLevel {
    return this.level;
  }

  setComponentLevel(component: string, level: LogLevel | LogLevelString): void {
    const parsed = parseLogLevel(level);
    this.componentLevels.set(component, parsed);
    globalComponentLevels.set(component, parsed);
  }

  getComponentLevel(component: string): LogLevel | undefined {
    return this.componentLevels.get(component) ?? globalComponentLevels.get(component);
  }

  resetToDefaults(): void {
    this.level = LogLevel.ERROR;
    this.componentLevels.clear();
  }

  child(namespace: string): Logger {
    return new Logger(namespace, {
      level: this.level,
      componentLevels: Object.fromEntries(this.componentLevels),
    });
  }
}

export const logger = new Logger();

export function createLogger(namespace: string, config?: Partial<LoggerConfig>): Logger {
  return new Logger(namespace, config);
}

export function initializeLogger(level?: LogLevel | LogLevelString): void {
  if (level !== undefined) {
    globalLevel = parseLogLevel(level);
    logger.setLevel(globalLevel);
  }
}
