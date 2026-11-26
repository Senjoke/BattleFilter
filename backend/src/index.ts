import app from './app';
import { createServer } from 'node:http';
import { attachAuctionSocket } from './auction/socket';

const PORT = process.env.PORT || 3000;

const server = createServer(app);
attachAuctionSocket(server);
server.listen(PORT, () => {
  console.log(`Server is running on port ${PORT}`);
});
