import { Server as SocketIOServer } from 'socket.io';
import { setupChatSocket, chatWsRateLimitStore } from '../src/services/chatSocket';
import { createServer } from 'http';
import { io as Client, Socket as ClientSocket } from 'socket.io-client';
import jwt from 'jsonwebtoken';

const JWT_SECRET = process.env.JWT_SECRET || 'pulse-test-jwt-secret-key-32-chars!!';

describe('Chat WebSocket API', () => {
  let io: SocketIOServer;
  let httpServer: any;
  let clientSocket: ClientSocket;
  let port: number;
  const testUserId = 'test-ws-user-uuid-1234';
  let validToken: string;

  beforeAll((done) => {
    validToken = jwt.sign({ id: testUserId, email: 'ws_test@example.com', role: 'USER', v: 1, purpose: 'access' }, JWT_SECRET);
    httpServer = createServer();
    io = new SocketIOServer(httpServer);
    setupChatSocket(io);

    httpServer.listen(() => {
      port = (httpServer.address() as any).port;
      clientSocket = Client(`http://localhost:${port}`, {
        auth: { token: validToken }
      });
      clientSocket.on('connect', done);
    });
  });

  afterAll(async () => {
    if (clientSocket && clientSocket.connected) {
      clientSocket.disconnect();
    }
    io.close();
    httpServer.close();
    await chatWsRateLimitStore.resetKey(testUserId);
  });

  it('should hit rate limiter when sending more than 40 messages in 15 minutes', (done) => {
    let rateLimitHit = false;

    clientSocket.on('chat:response', (data: any) => {
      if (data.isError && data.text.includes('exceeded the maximum chat rate limit')) {
        if (!rateLimitHit) {
          rateLimitHit = true;
          clientSocket.off('chat:response');
          done();
        }
      }
    });

    for (let i = 0; i < 42; i++) {
      clientSocket.emit('chat:message', `test message ${i}`);
    }
  }, 10000);
});
