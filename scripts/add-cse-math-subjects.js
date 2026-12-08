/**
 * Script to add new CSE and MATH subjects to the database
 * Run with: node scripts/add-cse-math-subjects.js
 * Requires MongoDB to be running and MONGODB_URI set in .env
 */

const mongoose = require('mongoose');
require('dotenv').config();

const { Department } = require('../models/department.model');
const { Subject } = require('../models/subject.model');

async function addSubjects() {
  try {
    // Connect to MongoDB
    const uri = process.env.MONGODB_URI || 'mongodb://localhost:27017/muster';
    await mongoose.connect(uri);
    console.log('Connected to MongoDB');

    // Find departments
    const cseDept = await Department.findOne({ code: 'CSE' });
    const mathDept = await Department.findOne({ code: 'MATH' });

    if (!cseDept) {
      throw new Error('CSE department not found');
    }
    if (!mathDept) {
      throw new Error('MATH department not found');
    }

    console.log(`Found CSE department: ${cseDept._id}`);
    console.log(`Found MATH department: ${mathDept._id}`);

    // CSE Subjects to add
    const cseSubjects = [
      {
        name: 'Operating Systems',
        courseCode: '25CSC301',
        shortForm: 'OS',
        credits: 3,
        type: 'Theory',
        regulation: '2025',
        slotsMin: 5,
        slotsTarget: 6,
        slotsMax: 7,
      },
      {
        name: 'Data Structures and Algorithms-II',
        courseCode: '25CSC321',
        shortForm: 'DSA2',
        credits: 4,
        type: 'Theory',
        regulation: '2025',
        slotsMin: 5,
        slotsTarget: 6,
        slotsMax: 7,
      },
      {
        name: 'Data Structures and Algorithms-II Laboratory',
        courseCode: '25CSC321',
        shortForm: 'DSA2 Lab',
        credits: 4,
        type: 'Lab',
        regulation: '2025',
        slotsMin: 3,
        slotsTarget: 3,
        slotsMax: 3,
      },
      {
        name: 'Database Management Systems',
        courseCode: '25CSC322',
        shortForm: 'DBMS',
        credits: 4,
        type: 'Theory',
        regulation: '2025',
        slotsMin: 5,
        slotsTarget: 6,
        slotsMax: 7,
      },
      {
        name: 'Database Management Systems Laboratory',
        courseCode: '25CSC322',
        shortForm: 'DBMS Lab',
        credits: 4,
        type: 'Lab',
        regulation: '2025',
        slotsMin: 3,
        slotsTarget: 3,
        slotsMax: 3,
      },
      {
        name: 'Knowledge Engineering, Vector Databases',
        courseCode: '25CSC323',
        shortForm: 'KEVD',
        credits: 4,
        type: 'Theory',
        regulation: '2025',
        slotsMin: 5,
        slotsTarget: 6,
        slotsMax: 7,
      },
      {
        name: 'Knowledge Engineering, Vector Databases Laboratory',
        courseCode: '25CSC323',
        shortForm: 'KEVD Lab',
        credits: 4,
        type: 'Lab',
        regulation: '2025',
        slotsMin: 3,
        slotsTarget: 3,
        slotsMax: 3,
      },
      {
        name: 'Operating Systems Laboratory',
        courseCode: '25CSC311',
        shortForm: 'OS Lab',
        credits: 1,
        type: 'Lab',
        regulation: '2025',
        slotsMin: 3,
        slotsTarget: 3,
        slotsMax: 3,
      },
    ];

    // MATH Subjects to add
    const mathSubjects = [
      {
        name: 'Statistical Methods in Data Analysis',
        courseCode: '25MAB301',
        shortForm: 'SMDA',
        credits: 3,
        type: 'Theory',
        regulation: '2025',
        slotsMin: 6,
        slotsTarget: 7,
        slotsMax: 8,
      },
    ];

    // Function to create subject with department info
    function createSubjectDoc(subj, dept) {
      return {
        name: subj.name,
        courseCode: subj.courseCode,
        code: subj.courseCode,
        shortForm: subj.shortForm,
        shortName: subj.shortForm,
        credits: subj.credits,
        type: subj.type,
        regulation: subj.regulation,
        slotsMin: subj.slotsMin,
        slotsTarget: subj.slotsTarget,
        slotsMax: subj.slotsMax,
        deptId: dept._id,
        deptName: dept.name,
        deptCode: dept.code,
        component: subj.type === 'Lab' ? 'lab' : 'theory',
        blockLength: subj.type === 'Lab' ? 3 : 1,
        category: 'easy',
      };
    }

    // Add CSE subjects
    console.log('\n--- Adding CSE Subjects ---');
    for (const subj of cseSubjects) {
      const doc = createSubjectDoc(subj, cseDept);
      try {
        const existing = await Subject.findOne({ subjectCode: doc.courseCode + '-' + doc.shortForm });
        if (existing) {
          console.log(`  SKIP: ${subj.name} (${doc.subjectCode}) - already exists`);
        } else {
          const created = await Subject.create(doc);
          console.log(`  ADDED: ${subj.name} (${created.subjectCode})`);
        }
      } catch (err) {
        if (err.code === 11000) {
          console.log(`  SKIP: ${subj.name} - duplicate key`);
        } else {
          console.error(`  ERROR: ${subj.name} - ${err.message}`);
        }
      }
    }

    // Add MATH subjects
    console.log('\n--- Adding MATH Subjects ---');
    for (const subj of mathSubjects) {
      const doc = createSubjectDoc(subj, mathDept);
      try {
        const existing = await Subject.findOne({ subjectCode: doc.courseCode + '-' + doc.shortForm });
        if (existing) {
          console.log(`  SKIP: ${subj.name} (${doc.subjectCode}) - already exists`);
        } else {
          const created = await Subject.create(doc);
          console.log(`  ADDED: ${subj.name} (${created.subjectCode})`);
        }
      } catch (err) {
        if (err.code === 11000) {
          console.log(`  SKIP: ${subj.name} - duplicate key`);
        } else {
          console.error(`  ERROR: ${subj.name} - ${err.message}`);
        }
      }
    }

    console.log('\nDone!');
    process.exit(0);
  } catch (err) {
    console.error('Fatal error:', err);
    process.exit(1);
  }
}

addSubjects();