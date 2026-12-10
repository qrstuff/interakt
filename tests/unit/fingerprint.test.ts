import { collectFingerprint, guardSource } from '../../src/context/fingerprint';

const mockPrepare = jest.fn().mockResolvedValue(undefined);
const mockSource = jest.fn().mockReturnValue('signal');
const mockHash = jest.fn().mockReturnValue('fingerprint');

jest.mock('@fingerprintjs/fingerprintjs', () => ({
  prepareForSources: () => mockPrepare(),
  sources: { signal: (options: unknown) => mockSource(options) },
  loadSources: jest.requireActual('@fingerprintjs/fingerprintjs').loadSources,
  hashComponents: (components: unknown) => mockHash(components)
}));

const options = { cache: {}, debug: false };
for (const stage of ['source', 'getter'] as const) {
  it(`rejects lifecycle invalidation in the microtask before the ${stage} resumes`, async () => {
    let generation = 0;
    const probe = jest.fn().mockReturnValue('signal');
    const check = async () => {
      queueMicrotask(() => {
        generation++;
      });
      return true;
    };
    if (stage === 'source') {
      await guardSource(probe, check, () => generation === 0)(options);
    } else {
      let consentCheck = async () => true;
      const getter = await guardSource(
        () => probe,
        () => consentCheck(),
        () => generation === 0
      )(options);
      consentCheck = check;
      if (typeof getter !== 'function') throw new Error('Expected getter');
      await getter();
    }
    expect(probe).not.toHaveBeenCalled();
  });
}

beforeEach(() => jest.clearAllMocks());

it('retains real source scheduling and hashes the collected component values', async () => {
  expect(
    await collectFingerprint(
      async () => true,
      () => true
    )
  ).toBe('fingerprint');
  expect(mockSource).toHaveBeenCalledTimes(1);
  expect(mockHash).toHaveBeenCalledWith({
    signal: { value: 'signal', duration: expect.any(Number) }
  });
});

it('does not start sources when the asynchronous idle preparation finishes after refusal', async () => {
  let consent = true;
  mockPrepare.mockImplementationOnce(async () => {
    consent = false;
  });
  expect(
    await collectFingerprint(
      async () => consent,
      () => true
    )
  ).toBeNull();
  expect(mockSource).not.toHaveBeenCalled();
  expect(mockHash).not.toHaveBeenCalled();
});

it('checks permission again when a scheduled source actually starts', async () => {
  let checks = 0;
  expect(
    await collectFingerprint(
      async () => ++checks === 1,
      () => true
    )
  ).toBeNull();
  expect(mockSource).not.toHaveBeenCalled();
});

for (const asynchronous of [false, true]) {
  it(`guards a ${asynchronous ? 'promise-returned' : 'synchronous'} deferred getter`, async () => {
    let consent = true;
    const probe = jest.fn().mockReturnValue('signal');
    const source = jest.fn(() => (asynchronous ? Promise.resolve(probe) : probe));
    const guarded = guardSource(
      source,
      async () => consent,
      () => true
    );
    const getter = await guarded(options);
    expect(source).toHaveBeenCalledTimes(1);
    expect(typeof getter).toBe('function');
    consent = false;
    if (typeof getter !== 'function') throw new Error('Expected deferred source getter');
    expect(await getter()).toBeUndefined();
    expect(probe).not.toHaveBeenCalled();
  });
}

it('does not start a source after destruction while an asynchronous grant is pending', async () => {
  let grant!: (value: boolean) => void;
  let active = true;
  const permission = new Promise<boolean>((resolve) => {
    grant = resolve;
  });
  const source = jest.fn();
  const pending = guardSource(
    source,
    async () => (await permission) && active,
    () => active
  )(options);
  active = false;
  grant(true);
  await pending;
  expect(source).not.toHaveBeenCalled();
});
