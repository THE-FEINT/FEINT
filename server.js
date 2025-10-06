// server.js
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const fs = require('fs');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

// قراءة الأسئلة من ملف JSON
const questions = JSON.parse(fs.readFileSync('questions.json', 'utf8'));

// إعدادات اللعبة
const MIN_PLAYERS = 3;
const MAX_PLAYERS = 5;
const WRITING_TIME = 30; // ثانية
const VOTING_TIME = 15; // ثانية

// حالة الغرفة (للتطبيق الأولي، نستخدم غرفة واحدة 'kalak_room')
const gameRoom = {
    id: 'kalak_room',
    players: {}, // {'socketId': {name: '...', score: 0, delete_option: false, status: '...'}}
    state: 'WAITING', // WAITING, WRITING, VOTING, SCORING
    currentQuestion: null,
    answers: [], // [{playerId: '...', text: '...'}, {playerId: '...', text: '...'}]
    correctAnswerText: '',
    correctAnswerPlayerId: null, // اللاعب الذي كتب الإجابة الصحيحة
    timer: null,
    timerSeconds: 0,
    roundNumber: 0
};

app.use(express.static(__dirname + '/public'));

app.get('/', (req, res) => {
    res.sendFile(__dirname + '/index.html');
});

function getRoomSize() {
    return Object.keys(gameRoom.players).length;
}

function updateRoomStatus() {
    const playersArray = Object.values(gameRoom.players).map(p => ({
        name: p.name,
        score: p.score,
        status: p.status,
        delete_option: p.delete_option // إرسال ميزة الحذف للعميل
    }));

    io.to(gameRoom.id).emit('room_status', {
        state: gameRoom.state,
        players: playersArray,
        roundNumber: gameRoom.roundNumber,
        question: gameRoom.currentQuestion ? {
            category: gameRoom.currentQuestion.category,
            question: gameRoom.currentQuestion.question
        } : null,
        answers: gameRoom.answers.map(a => ({ id: a.id, text: a.text.length > 0 ? 'Answer Submitted' : '' })), // إخفاء الإجابات حتى مرحلة التصويت
        timerSeconds: gameRoom.timerSeconds
    });
}

function startGame() {
    if (gameRoom.state !== 'WAITING' && gameRoom.state !== 'SCORING' && gameRoom.state !== 'VOTING') return;

    if (getRoomSize() < MIN_PLAYERS) {
        io.to(gameRoom.id).emit('message', `ننتظر ${MIN_PLAYERS - getRoomSize()} لاعب آخر لبدء اللعبة.`);
        return;
    }

    gameRoom.roundNumber++;
    startWritingPhase();
}

function startWritingPhase() {
    gameRoom.state = 'WRITING';
    gameRoom.answers = [];
    gameRoom.timerSeconds = WRITING_TIME;

    // اختيار سؤال عشوائي
    const randomIndex = Math.floor(Math.random() * questions.length);
    gameRoom.currentQuestion = questions[randomIndex];
    gameRoom.correctAnswerText = gameRoom.currentQuestion.correct_answer;
    gameRoom.correctAnswerPlayerId = null; // سيتم تحديده لاحقاً

    // إعادة تعيين حالة اللاعبين
    Object.keys(gameRoom.players).forEach(id => {
        gameRoom.players[id].status = 'WAITING_FOR_ANSWER';
    });

    io.to(gameRoom.id).emit('game_start', {
        question: gameRoom.currentQuestion.question,
        category: gameRoom.currentQuestion.category,
        writingTime: WRITING_TIME
    });

    updateRoomStatus();
    startTimer(WRITING_TIME, endWritingPhase);
}

function endWritingPhase() {
    // إدخال الإجابة الصحيحة كإجابة خادعة إذا لم يكتبها أحد
    const correctFound = gameRoom.answers.some(a => a.text.toLowerCase() === gameRoom.correctAnswerText.toLowerCase());

    if (!correctFound) {
        // إنشاء إجابة صحيحة خادعة من قبل الخادم
        const serverAnswer = {
            id: 'server_correct',
            playerId: 'SERVER',
            text: gameRoom.correctAnswerText,
            isCorrect: true
        };
        gameRoom.answers.push(serverAnswer);
    }

    // إضافة الإجابات الوهمية المتبقية من قائمة الأسئلة في حال لم يكتمل العدد (اختياري)
    /*
    const requiredFakes = getRoomSize() - gameRoom.answers.length;
    if (requiredFakes > 0) {
        for (let i = 0; i < requiredFakes && i < gameRoom.currentQuestion.fake_answers.length; i++) {
            gameRoom.answers.push({
                id: `fake_${i}`,
                playerId: 'SERVER_FAKE',
                text: gameRoom.currentQuestion.fake_answers[i],
                isCorrect: false
            });
        }
    }
    */

    // خلط الإجابات
    gameRoom.answers.sort(() => Math.random() - 0.5);

    // تجهيز الإجابات للعرض (إظهار النصوص)
    const answersForVoting = gameRoom.answers.map((ans, index) => ({
        id: ans.id,
        text: ans.text,
        index: index
    }));

    gameRoom.state = 'VOTING';
    gameRoom.timerSeconds = VOTING_TIME;

    Object.keys(gameRoom.players).forEach(id => {
        gameRoom.players[id].status = 'WAITING_FOR_VOTE';
        gameRoom.players[id].votedFor = null; // إعادة تعيين التصويت
    });

    io.to(gameRoom.id).emit('start_voting', {
        answers: answersForVoting,
        votingTime: VOTING_TIME
    });

    updateRoomStatus();
    startTimer(VOTING_TIME, endVotingPhase);
}

function endVotingPhase() {
    gameRoom.state = 'SCORING';
    gameRoom.timerSeconds = 0;
    clearInterval(gameRoom.timer);

    const scoresUpdate = {};
    const votingResults = {}; // {answerId: [voterIds]}

    // 1. تجميع نتائج التصويت
    Object.keys(gameRoom.players).forEach(playerId => {
        const vote = gameRoom.players[playerId].votedFor;
        if (vote) {
            if (!votingResults[vote]) {
                votingResults[vote] = [];
            }
            votingResults[vote].push(playerId);
        }
        // إعداد لتحديث النقاط
        scoresUpdate[playerId] = { pointsGained: 0 };
    });

    // 2. توزيع النقاط والميزات
    gameRoom.answers.forEach(answer => {
        const voters = votingResults[answer.id] || [];
        
        if (answer.text.toLowerCase() === gameRoom.correctAnswerText.toLowerCase()) {
            // حالة: الإجابة الصحيحة
            // إذا كانت الإجابة الصحيحة كتبها لاعب
            if (answer.playerId && answer.playerId !== 'SERVER') {
                // اللاعب الذي كتب الإجابة الصحيحة يحصل على نقطة وميزة الحذف
                gameRoom.players[answer.playerId].score += 1;
                gameRoom.players[answer.playerId].delete_option = true;
                scoresUpdate[answer.playerId].pointsGained += 1;
            }

            // اللاعبون الذين صوتوا للإجابة الصحيحة
            voters.forEach(voterId => {
                gameRoom.players[voterId].score += 1; // 1 نقطة لاختيار الإجابة الصحيحة
                scoresUpdate[voterId].pointsGained += 1;
            });
        } else if (voters.length > 0) {
            // حالة: الإجابة الخادعة التي تم اختيارها
            if (answer.playerId && answer.playerId !== 'SERVER' && answer.playerId !== 'SERVER_FAKE') {
                // اللاعب الذي كتب الإجابة الخادعة يحصل على نقطة لكل مصوت
                const points = voters.length * 1;
                gameRoom.players[answer.playerId].score += points;
                scoresUpdate[answer.playerId].pointsGained += points;
            }
        }
    });

    // إرسال نتائج الجولة
    io.to(gameRoom.id).emit('round_results', {
        correctAnswer: gameRoom.correctAnswerText,
        votingResults: votingResults,
        answers: gameRoom.answers,
        scoresUpdate: scoresUpdate,
        allPlayers: Object.values(gameRoom.players).map(p => ({ name: p.name, score: p.score }))
    });

    updateRoomStatus();
    // بدء الجولة التالية بعد 5 ثواني
    setTimeout(startGame, 5000);
}


function startTimer(duration, callback) {
    if (gameRoom.timer) {
        clearInterval(gameRoom.timer);
    }

    gameRoom.timerSeconds = duration;
    gameRoom.timer = setInterval(() => {
        gameRoom.timerSeconds--;
        io.to(gameRoom.id).emit('timer_tick', gameRoom.timerSeconds);

        if (gameRoom.timerSeconds <= 0) {
            clearInterval(gameRoom.timer);
            callback();
        }
    }, 1000);
}

// ---------------------- Socket.io Connections ----------------------
io.on('connection', (socket) => {
    console.log('A user connected:', socket.id);

    socket.on('join_game', (playerName) => {
        if (getRoomSize() >= MAX_PLAYERS) {
            socket.emit('message', 'الغرفة ممتلئة. لا يمكن الانضمام.');
            return;
        }

        // إضافة اللاعب للغرفة وحالة اللعبة
        socket.join(gameRoom.id);
        gameRoom.players[socket.id] = {
            name: playerName,
            score: 0,
            delete_option: false, // ميزة حذف الإجابة
            status: 'WAITING'
        };

        io.to(gameRoom.id).emit('message', `${playerName} انضم للعبة.`);

        if (getRoomSize() >= MIN_PLAYERS && gameRoom.state === 'WAITING') {
            startGame();
        } else {
            updateRoomStatus();
        }
    });

    socket.on('submit_answer', (answerText) => {
        if (gameRoom.state !== 'WRITING' || !gameRoom.players[socket.id]) return;

        const player = gameRoom.players[socket.id];
        if (player.status !== 'WAITING_FOR_ANSWER') return;

        const isCorrect = answerText.toLowerCase() === gameRoom.correctAnswerText.toLowerCase();

        // تسجيل الإجابة
        const newAnswer = {
            id: `ans_${socket.id}`, // معرف فريد للإجابة
            playerId: socket.id,
            text: answerText,
            isCorrect: isCorrect
        };

        // إذا كانت الإجابة الصحيحة، قم بتسجيل من كتبها
        if (isCorrect) {
            gameRoom.correctAnswerPlayerId = socket.id;
        }

        gameRoom.answers.push(newAnswer);
        player.status = 'ANSWERED';

        // إشعار اللاعبين الآخرين بتقديم إجابة
        io.to(gameRoom.id).emit('player_submitted', player.name);
        updateRoomStatus();

        // فحص ما إذا كان جميع اللاعبين قد أجابوا
        const allAnswered = Object.values(gameRoom.players).every(p => p.status === 'ANSWERED' || p.status === 'WAITING');
        if (allAnswered) {
            endWritingPhase(); // الانتقال المباشر للتصويت
        }
    });

    socket.on('submit_vote', (answerId) => {
        if (gameRoom.state !== 'VOTING' || !gameRoom.players[socket.id]) return;

        const player = gameRoom.players[socket.id];
        if (player.status !== 'WAITING_FOR_VOTE') return;

        // التحقق من أن اللاعب لم يصوت لإجابته الخاصة (إذا كان قد أجاب)
        const selfAnswer = gameRoom.answers.find(a => a.playerId === socket.id);
        if (selfAnswer && selfAnswer.id === answerId) {
             socket.emit('message', 'لا يمكنك التصويت لإجابتك الخاصة!');
             return;
        }

        player.votedFor = answerId;
        player.status = 'VOTED';

        // إشعار اللاعبين الآخرين
        io.to(gameRoom.id).emit('player_voted', player.name);
        updateRoomStatus();

        // فحص ما إذا كان جميع اللاعبين قد صوتوا
        const allVoted = Object.values(gameRoom.players).every(p => p.status === 'VOTED' || p.status === 'WAITING');
        if (allVoted) {
            endVotingPhase(); // الانتقال المباشر للنتائج
        }
    });

    socket.on('disconnect', () => {
        console.log('User disconnected:', socket.id);
        const playerName = gameRoom.players[socket.id] ? gameRoom.players[socket.id].name : 'لاعب مجهول';
        delete gameRoom.players[socket.id];

        if (getRoomSize() < MIN_PLAYERS && gameRoom.state !== 'WAITING') {
            io.to(gameRoom.id).emit('message', `اللاعب ${playerName} غادر. عدد اللاعبين أقل من الحد الأدنى. تم إيقاف الجولة.`);
            if (gameRoom.timer) clearInterval(gameRoom.timer);
            gameRoom.state = 'WAITING';
        } else if (getRoomSize() > 0) {
            io.to(gameRoom.id).emit('message', `${playerName} غادر اللعبة.`);
            updateRoomStatus();
        }
    });
});

server.listen(3000, () => {
    console.log('Server listening on port 3000');
});