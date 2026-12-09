import {computed, effect, Injector, inject, runInInjectionContext, Signal, signal, WritableSignal} from '@angular/core';
import {toSignal} from '@angular/core/rxjs-interop';
import {FieldTree, form, FormOptions, SchemaFn} from '@angular/forms/signals';
import {parse} from 'qs';
import {Observable} from 'rxjs';

import {ParseFn} from './parse-fn';
import {QsHttpParams} from './qs-http-params';
import {SerializeFn} from './serialize-fn';

export class BaseSignalFilter {
  /**
   * fields to update from query string
   * @protected
   */
  static readonly filterProperties = new Map<keyof BaseSignalFilter, ParseFn[]>();

  /**
   * how to serialize
   * @protected
   */
  static readonly serializeField = new Map<keyof BaseSignalFilter, SerializeFn>();

  protected static defaultPage = 1;

  static schema: SchemaFn<any> = () => {};

  readonly key = signal('').asReadonly();

  readonly limitOptions = signal<number[]>([]).asReadonly();

  readonly page = signal((this.constructor as typeof BaseSignalFilter).defaultPage);

  readonly limit: WritableSignal<number>;

  readonly query: Signal<any>;

  declare readonly form: FieldTree<Omit<typeof this, 'editable' | 'form'>>;

  declare readonly editable: WritableSignal<Omit<typeof this, 'editable' | 'form'>>;

  readonly q = computed(() => this.toQueryParams());

  readonly serialized = computed(() => this.serialize());

  readonly isEmpty = computed(() => {
    const serialized = {
      ...this.serialized(),
      page: null,
      limit: null,
    };

    return Object
      .values(serialized)
      .every((v: unknown) =>
        Array.isArray(v)
          ? v.length === 0 || v.every(m => typeof m === 'number' || typeof m === 'boolean' ? false : !m)
          : typeof v === 'number' || typeof v === 'boolean' ? false : !v,
      );
  });

  readonly qsQueryParams = computed(() =>
    new QsHttpParams(
      {
        ...this.serialized(),
        limit: this.limit(),
        page: this.page(),
      },
      {
        skipNulls: true,
      },
    ),
  );

  constructor(
    private readonly defaultLimit: number | undefined,
    queryParams?: Observable<any>,
    formOptions?: FormOptions<Omit<typeof this, 'editable' | 'form'>>,
    private readonly injector: Injector = inject(Injector),
  ) {
    if (
      defaultLimit !== undefined
      && this.limitOptions().length
      && !this.limitOptions().includes(defaultLimit)
    ) {
      throw new Error(`invalid limit: ${this.constructor.name} ${defaultLimit}: expected ${(this.constructor as any).limitOptions.join(', ')}`);
    }

    this.limit = signal(defaultLimit ?? 0);
    this.query = runInInjectionContext(
      this.injector,
      () => queryParams
        ? toSignal(queryParams, {injector: this.injector})
        : signal(null).asReadonly(),
    );

    if (this.defaultLimit !== undefined) {
      this.editable = signal<typeof this>(this.serialize() as any, {
        equal: (a, b) => JSON.stringify(a) === JSON.stringify(b),
      });

      this.form = runInInjectionContext(
        this.injector,
        () => this.createFrom(formOptions) as any,
      );

      runInInjectionContext(this.injector, () => {
        effect(() => {
          this.transformParams();
        }, {injector: this.injector});

        let firstChange = true;

        effect(() => {
          if (this.editable()) {
            if (firstChange) {
              firstChange = false;
            } else {
              this.page.set((this.constructor as typeof BaseSignalFilter).defaultPage);
            }
          }
        }, {injector: this.injector});
      });

      if (this.query()) {
        this.transformParams();
      }
    }
  }

  toQueryParams(): Record<string, any> {
    const ret = this.serialize();

    return Object
      .entries(ret)
      .reduce(
        (r, [key, value]) => {
          const k = !this.key()
            ? key
            : `${this.key()}[${key as string}]`;

          const v = typeof value === 'boolean' || typeof value === 'number'
            ? value
            : value || null;

          r[k] = v;

          return r;
        },
        {} as Record<string, any>,
      );

  }

  protected transformParams(): void {
    const query = this.query();

    if (!query) {
      if (this.limit() == null) {
        this.limit.set(this.defaultLimit ?? 0);
      }
      if (this.page() == null) {
        this.page.set((this.constructor as typeof BaseSignalFilter).defaultPage);
      }

      const fields: Record<any, any> = {...this.editable()};

      for (const [key] of (this.constructor as typeof BaseSignalFilter).filterProperties.entries()) {
        if (fields[key] === undefined) {
          fields[key] = this[key];
        }
      }

      this.editable.set(fields as any);
      return;
    }

    let queryParams: Record<string, any>;

    if (typeof query === 'string') {
      queryParams = parse(query.replace(/^\?/, ''), {
        arrayLimit: 5000,
        parameterLimit: 8000,
      }) as Record<string, any>;
    } else {
      queryParams = {};

      for (const [key, value] of Object.entries(query as Record<string, unknown>)) {
        queryParams[key.endsWith('[]') ? key.slice(0, -2) : key] = value;
      }
    }

    if (this.key()) {
      queryParams = queryParams[this.key()] ?? {};
    }

    this.page.set(Number(queryParams['page']) || (this.constructor as typeof BaseSignalFilter).defaultPage);
    this.limit.set(
      this.limitOptions().includes(Number(queryParams['limit']))
        ? Number(queryParams['limit'])
        : this.defaultLimit ?? 0,
    );

    const fields = {} as Record<string, any>;

    for (const [key, parsers] of (this.constructor as typeof BaseSignalFilter).filterProperties.entries()) {
      fields[key] = (queryParams[key] as any) ?? this[key];
      for (const parser of parsers) {
        fields[key] = parser(fields[key]);
      }
    }

    this.editable.set(fields as any);
  }

  protected serialize(): Record<string, any> {
    const klass = (this.constructor as typeof BaseSignalFilter);

    return [...klass.filterProperties.keys()].reduce(
      (ret, key) => {
        const property = this.editable ? (this.editable() as any)[key] : this[key];

        return {
          ...ret,
          [key]: klass.serializeField.has(key)
            ? klass.serializeField.get(key)!(property, this.editable ? this.editable() as any : this)
            : property,
        };
      },
      {
        page: (this.constructor as typeof BaseSignalFilter).defaultPage === this.page() ? null : this.page().toString(),
        limit: this.limitOptions().length ? (this.limit()?.toString() ?? null) : null,
      },
    );
  }

  protected createFrom(
    formOptions?: FormOptions<Omit<typeof this, 'editable' | 'form'>>,
  ): FieldTree<Omit<typeof this, 'editable' | 'form'>> {
    return form(
      this.editable,
      (this.constructor as typeof BaseSignalFilter).schema,
      {...formOptions, injector: this.injector},
    );
  }
}
