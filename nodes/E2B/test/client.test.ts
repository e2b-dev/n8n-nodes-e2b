import type { IExecuteFunctions } from 'n8n-workflow';
import { NodeApiError } from 'n8n-workflow';

import * as packageJson from '../../../package.json';
import { connectSandbox, createSandbox, deleteSnapshot, readSandboxFile } from '../client';

const INTEGRATION_USER_AGENT = `n8n-nodes-e2b/${packageJson.version}`;

function setupConnection() {
	const executeFunctions = {
		getNode: vi.fn().mockReturnValue({
			id: 'e2b-node',
			name: 'E2B',
			type: '@e2b/n8n-nodes-e2b.e2b',
			typeVersion: 1,
			position: [0, 0],
			parameters: {},
		}),
		helpers: {
			httpRequest: vi.fn(),
			httpRequestWithAuthentication: vi.fn(),
		},
	} as unknown as IExecuteFunctions;

	return {
		executeFunctions,
		connection: {
			executeFunctions,
			credentials: { apiKey: 'api-key' },
			timeoutMs: 120_000,
		},
	};
}

describe('E2B client', () => {
	it('attributes API requests to the versioned n8n integration', async () => {
		const { connection, executeFunctions } = setupConnection();
		executeFunctions.helpers.httpRequestWithAuthentication.mockResolvedValue({ statusCode: 204 });

		await deleteSnapshot(connection, 'snap-node:default');

		expect(executeFunctions.helpers.httpRequestWithAuthentication).toHaveBeenCalledWith(
			'e2bApi',
			expect.objectContaining({
				headers: {
					'User-Agent': INTEGRATION_USER_AGENT,
				},
			}),
		);
	});

	it('attributes sandbox requests to the versioned n8n integration', async () => {
		const { connection, executeFunctions } = setupConnection();
		executeFunctions.helpers.httpRequest.mockResolvedValue({
			statusCode: 200,
			body: 'hello',
		});

		await readSandboxFile(
			connection,
			{
				sandboxId: 'sb-test',
				envdVersion: '0.4.0',
			},
			'/tmp/hello.txt',
			'text',
		);

		expect(executeFunctions.helpers.httpRequest).toHaveBeenCalledWith(
			expect.objectContaining({
				headers: expect.objectContaining({
					'User-Agent': INTEGRATION_USER_AGENT,
				}),
			}),
		);
	});

	it('preserves HTTP status and response body for full-response API errors', async () => {
		const { connection, executeFunctions } = setupConnection();
		const responseBody = {
			message: 'Sandbox quota exceeded',
			code: 'quota_exceeded',
			limit: 20,
		};
		executeFunctions.helpers.httpRequestWithAuthentication.mockResolvedValue({
			statusCode: 429,
			headers: { 'retry-after': '60' },
			body: responseBody,
		});

		let error: unknown;
		try {
			await deleteSnapshot(connection, 'snap-node:default');
		} catch (caught) {
			error = caught;
		}

		expect(error).toBeInstanceOf(NodeApiError);
		expect(error).toMatchObject({
			httpCode: '429',
			description: 'Sandbox quota exceeded',
			errorResponse: expect.objectContaining({
				statusCode: 429,
				body: responseBody,
			}),
			context: {
				data: responseBody,
			},
		});
	});

	describe('sandbox lifecycle on /v2/sandboxes (INT-317)', () => {
		const sandboxResponse = {
			templateID: 'base',
			sandboxID: 'sb-v2',
			clientID: 'client',
			envdVersion: '0.4.0',
			envdAccessToken: 'envd-token',
			trafficAccessToken: 'traffic-token',
			domain: 'e2b.app',
		};

		it('creates a sandbox with the NewSandboxV2 body', async () => {
			const { connection, executeFunctions } = setupConnection();
			executeFunctions.helpers.httpRequestWithAuthentication.mockResolvedValue(sandboxResponse);

			const sandbox = await createSandbox(connection, {
				template: 'base',
				metadata: { run: 'n8n' },
				envs: { FOO: 'bar' },
				volumeMounts: { '/data': 'my-volume' },
				allowInternetAccess: false,
				timeoutMs: 120_000,
			});

			const request = executeFunctions.helpers.httpRequestWithAuthentication.mock.calls[0][1];
			expect(request).toMatchObject({ method: 'POST', url: 'https://api.e2b.app/v2/sandboxes' });
			expect(request.body).toEqual({
				templateID: 'base',
				metadata: { run: 'n8n' },
				envVars: { FOO: 'bar' },
				timeout: 120,
				allow_internet_access: false,
				volumeMounts: [{ name: 'my-volume', path: '/data' }],
			});
			expect(sandbox).toEqual({
				sandboxId: 'sb-v2',
				sandboxDomain: 'e2b.app',
				envdVersion: '0.4.0',
				envdAccessToken: 'envd-token',
				trafficAccessToken: 'traffic-token',
			});
		});

		it('connects to a sandbox through the v2 connect endpoint', async () => {
			const { connection, executeFunctions } = setupConnection();
			executeFunctions.helpers.httpRequestWithAuthentication.mockResolvedValue(sandboxResponse);

			const sandbox = await connectSandbox(connection, 'sb-v2');

			expect(executeFunctions.helpers.httpRequestWithAuthentication).toHaveBeenCalledWith(
				'e2bApi',
				expect.objectContaining({
					method: 'POST',
					url: 'https://api.e2b.app/v2/sandboxes/sb-v2/connect',
					body: { timeout: 300 },
				}),
			);
			expect(sandbox.sandboxId).toBe('sb-v2');
		});

		it('sends at least 1 second as the v2 timeout', async () => {
			const { connection, executeFunctions } = setupConnection();
			executeFunctions.helpers.httpRequestWithAuthentication.mockResolvedValue(sandboxResponse);

			await createSandbox(connection, { allowInternetAccess: true, timeoutMs: 400 });

			expect(executeFunctions.helpers.httpRequestWithAuthentication.mock.calls[0][1].body).toMatchObject({
				templateID: 'base',
				timeout: 1,
			});
		});
	});
});
